import { Icon } from './icons.jsx';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { requestJson, streamAnswer, tabArrow, withQuery } from './api.js';
import { ASK_EVENT } from './ask.js';
import { getPlace, subscribePlace } from '../../codemap/static/inspector-place.mjs';
import { GuideResults, HistoryEntries, MapEntries, SearchResults } from './discovery.jsx';

const stages = {
  searching: 'Ищем фрагменты…', generating: 'Готовим ответ…', verifying: 'Проверяем источники…',
};
const tabs = { inspector: 'Инспектор', questions: 'Вопросы', map: 'Карта', search: 'Поиск' };
const plainTabs = ['questions', 'map', 'search'];
const inspectorTabs = ['inspector', ...plainTabs];

function InlineCode({ text }) {
  return text.split(/`([^`\n]+)`/).map((part, index) => (index % 2 === 0 ? part : <code key={index}>{part}</code>));
}

// Адрес DeepWiki в тексте ошибки становится ссылкой: по нему репозиторий ставят на индексацию.
function ErrorText({ text }) {
  return text.split(/(https:\/\/deepwiki\.com\/[\w./-]+)/).map((part, index) => (index % 2 === 0 ? part
    : <a key={index} href={part} target="_blank" rel="noopener noreferrer">{part}</a>));
}

// Ответ внешнего MCP-сервера DeepWiki: он не проверен по снимку, поэтому подписан и вынесен отдельно от своих ответов.
function WikiEntries({ entries }) {
  return entries.map(({ question, answer, url, call }, index) => (
    <article className="question-entry" key={`wiki-${index}`}>
      <p className="external-label">DeepWiki через MCP · ответ не проверен по строкам снимка</p>
      <h3>{question}</h3>
      <p className="external-answer"><InlineCode text={answer} /></p>
      {url && <a className="command github-link" href={url} target="_blank" rel="noopener noreferrer">
        <span className="github-label">Открыть в DeepWiki</span><Icon name="external" /></a>}
      <details className="external-call">
        <summary>Как вызван MCP</summary>
        <p>Сервер: <code>{call.server}</code>, инструмент: <code>{call.tool}</code></p>
        <pre>{JSON.stringify(call.arguments, null, 2)}</pre>
      </details>
    </article>
  ));
}

function Questions({ snapshot, urls, active, openSource, selected }) {
  const [entries, setEntries] = useState(null);
  const [question, setQuestion] = useState('');
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [stage, setStage] = useState('');
  const [pending, setPending] = useState(false);
  const [wiki, setWiki] = useState([]);
  const [wikiPending, setWikiPending] = useState(false);
  const body = useRef(null);
  const input = useRef(null);
  const send = useRef(null);
  const scrollRequested = useRef(false);
  const request = useRef(null);

  async function loadHistory() {
    setLoading(true);
    setLoadError('');
    const controller = new AbortController();
    request.current = controller;
    try {
      const { data } = await requestJson(withQuery(urls.history, snapshot), { signal: controller.signal });
      scrollRequested.current = true;
      setEntries(data);
    } catch (error) { if (!controller.signal.aborted) setLoadError(error.message); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }

  useEffect(() => {
    const fill = (event) => setQuestion(String(event.detail ?? '').slice(0, 500));
    window.addEventListener(ASK_EVENT, fill);
    return () => window.removeEventListener(ASK_EVENT, fill);
  }, []);
  useEffect(() => {
    loadHistory();
    return () => request.current?.abort();
  }, []);

  useLayoutEffect(() => {
    if (active && scrollRequested.current && body.current?.clientHeight) {
      body.current.scrollTop = body.current.scrollHeight;
      scrollRequested.current = false;
    }
  }, [entries, active]);

  async function submit(event) {
    event.preventDefault();
    const value = question.trim();
    if (!value || loading || pending) return;
    setError('');
    setPending(true);
    setStage('searching');
    const focusInput = document.activeElement === send.current;
    const controller = new AbortController();
    request.current = controller;
    try {
      const data = await streamAnswer(urls.ask, { ...snapshot, question: value }, setStage, controller.signal);
      scrollRequested.current = true;
      setEntries((previous) => [...(previous ?? []), { ...data, question: value }]);
      setQuestion('');
    } catch (error) { if (!controller.signal.aborted) setError(error.message); }
    finally {
      if (!controller.signal.aborted) {
        setStage('');
        setPending(false);
        if (focusInput && document.activeElement === document.body && input.current?.getClientRects().length) input.current.focus();
      }
    }
  }

  async function askWiki() {
    const value = question.trim();
    if (!value || loading || pending || wikiPending) { if (!value) setError('Введите вопрос.'); return; }
    setError('');
    setWikiPending(true);
    try {
      const { data } = await requestJson(urls.deepwiki, { method: 'POST', body: { ...snapshot, question: value } });
      scrollRequested.current = true;
      setWiki((previous) => [...previous, { ...data, question: value }]);
      setQuestion('');
    } catch (error) { setError(error.message); }
    finally { setWikiPending(false); }
  }

  useLayoutEffect(() => {
    if (wiki.length && body.current?.clientHeight) body.current.scrollTop = body.current.scrollHeight;
  }, [wiki]);

  return <div id="questions-content" className="question-tab-panel" role="tabpanel" aria-labelledby="questions-tab" hidden={!active}>
    <div ref={body} className="question-body" role="region" aria-label="История вопросов" tabIndex={0}>
      <p className="loading history-status" role="status">{loading ? 'Загружаем историю…' : entries?.length === 0 && !wiki.length ? 'В этом снимке пока нет вопросов' : ''}</p>
      {loadError && <><p className="error" role="alert">{loadError}</p>
        <button className="command" type="button" onClick={loadHistory} disabled={pending}>Повторить</button></>}
      <div className="question-entries"><HistoryEntries entries={entries ?? []} openSource={openSource} selected={selected} /><WikiEntries entries={wiki} /></div>
    </div>
    <form className="question-form" onSubmit={submit}>
      <label htmlFor="code-question">Вопрос к текущему снимку</label>
      <div className="form-row">
        <input ref={input} id="code-question" name="question" maxLength={500} autoComplete="off" enterKeyHint="send"
          required value={question} readOnly={pending || wikiPending} onChange={(event) => setQuestion(event.target.value)}
          placeholder={snapshot.repository === 'pallets/click' ? 'Где Click преобразует значение опции в целое число?' : 'Где обрабатывается входное значение?'} />
        <div className="question-actions">
          <button className="command" type="button" onClick={askWiki} disabled={loading || pending || wikiPending}
            title="Тот же вопрос уйдёт на внешний MCP-сервер DeepWiki. Ответ не проверяется по снимку.">Спросить у DeepWiki</button>
          <button ref={send} className="import-button" type="submit" disabled={loading || pending || wikiPending}>Спросить</button>
        </div>
      </div>
      <p className="loading question-status" role="status">{wikiPending ? 'Спрашиваем DeepWiki через MCP…' : stages[stage]}</p>
      {error && <p className="error question-error" role="alert"><ErrorText text={error} /></p>}
    </form>
  </div>;
}

function ProjectMap({ snapshot, urls, active, openSource }) {
  const [groups, setGroups] = useState(null);
  const [guide, setGuide] = useState(null);
  const [mapError, setMapError] = useState('');
  const [guideError, setGuideError] = useState('');
  const [mapStatus, setMapStatus] = useState('');
  const [guideStatus, setGuideStatus] = useState('');
  const [method, setMethod] = useState('GET');
  const loaded = useRef(false);
  const body = useRef(null);
  const action = useRef(null);

  async function loadGuide() {
    setGuideError('');
    setGuideStatus('Загружаем путеводитель…');
    try { setGuide((await requestJson(withQuery(urls.guide, snapshot))).data); }
    catch (error) { setGuideError(error.message); }
    finally { setGuideStatus(''); }
  }

  async function loadMap(method) {
    setMapError('');
    setMapStatus(method === 'GET' ? 'Загружаем карту…' : 'Строим карту…');
    setMethod(method);
    try {
      const request = method === 'GET' ? requestJson(withQuery(urls.map, snapshot))
        : requestJson(urls.map, { method: 'POST', body: snapshot });
      const { data } = await request;
      if (data.groups.length && document.activeElement === action.current) body.current.focus();
      setGroups(data.groups);
      setMethod('POST');
    } catch (error) { setMapError(error.message); }
    finally { setMapStatus(''); }
  }

  useEffect(() => {
    if (active && !loaded.current) {
      loaded.current = true;
      loadGuide();
      loadMap('GET');
    }
  }, [active]);

  const noGuide = guide && Object.values(guide).every((items) => !items.length);
  return <div id="map-content" className="question-tab-panel" role="tabpanel" aria-labelledby="map-tab" hidden={!active}>
    <div ref={body} className="question-body" role="region" aria-label="Карта репозитория" tabIndex={0}>
      <p className="loading map-status" role="status">{mapStatus}</p>
      {mapError && <p className="error" role="alert">{mapError}</p>}
      {(mapError || groups?.length === 0) && <button ref={action} className="command map-action" type="button"
        aria-disabled={Boolean(mapStatus)} onClick={() => { if (!mapStatus) loadMap(method); }}>{mapError ? 'Повторить' : 'Построить карту'}</button>}
      <section className="repository-guide" aria-labelledby="guide-title">
        <h2 id="guide-title">Путеводитель</h2>
        <p className="loading guide-status" role="status">{guideStatus || (noGuide ? 'В снимке нет файлов для путеводителя' : '')}</p>
        {guideError && <><p className="error" role="alert">{guideError}</p>
          <button className="command" type="button" onClick={loadGuide}>Повторить</button></>}
        {guide && <div className="guide-entries"><GuideResults guide={guide} openSource={openSource} /></div>}
      </section>
      <div className="question-entries"><MapEntries groups={groups ?? []} openSource={openSource} /></div>
    </div>
  </div>;
}

function Search({ snapshot, urls, active, openSource }) {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState('semantic');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const body = useRef(null);

  async function submit(event) {
    event.preventDefault();
    if (!query.trim() || pending) return;
    setPending(true);
    setError('');
    setResult(null);
    body.current.scrollTop = 0;
    try { setResult((await requestJson(withQuery(urls.search, { ...snapshot, query: query.trim(), mode }))).data); }
    catch (error) { setError(error.message); }
    finally { setPending(false); }
  }

  let status = '';
  if (pending) status = 'Ищем фрагменты…';
  else if (result) {
    const count = result.hits.length ? `Найдено фрагментов: ${result.hits.length}` : 'Совпадений не найдено';
    status = result.fallback ? `Смысловой поиск недоступен. Поиск по словам. ${count}` : count;
  }

  return <div id="search-content" className="question-tab-panel search-tab-panel" role="tabpanel" aria-labelledby="search-tab" hidden={!active}>
    <form className="search-form" onSubmit={submit}>
      <label htmlFor="code-search">Поиск по коду</label>
      <div className="form-row">
        <input id="code-search" name="query" type="search" maxLength={500} value={query} required
          placeholder="Проверка входных данных" autoComplete="off" onChange={(event) => setQuery(event.target.value)} />
        <button className="import-button" type="submit" aria-disabled={pending}>Найти</button>
      </div>
      <div className="search-mode"><label htmlFor="search-mode">Режим</label>
        <select id="search-mode" name="mode" value={mode} onChange={(event) => setMode(event.target.value)}>
          <option value="semantic">По смыслу</option><option value="text">По словам</option>
          <option value="hybrid">Смешанный</option><option value="graph">Смешанный с графом</option>
        </select>
      </div>
    </form>
    <div ref={body} className="question-body" role="region" aria-label="Результаты поиска" tabIndex={0}>
      <p className="loading search-status" role="status">{status}</p>
      {result?.also_searched?.length > 0 && <p className="search-also">Модель подсказала, как это записано в коде: <code>{result.also_searched.join(', ')}</code></p>}
      {error && <p className="error search-error" role="alert">{error}</p>}
      <ul className="question-sources search-results" aria-label="Найденные фрагменты" role="list">
        <SearchResults hits={result?.hits ?? []} openSource={openSource} />
      </ul>
    </div>
  </div>;
}

export function AssistantPanel({ snapshot, urls, open, activeTab, setActiveTab, close, openSource, panel, resize, narrow, selected }) {
  const place = useSyncExternalStore(subscribePlace, getPlace);
  const tabNames = place === 'right' ? inspectorTabs : plainTabs;
  useEffect(() => { if (place !== 'right' && activeTab === 'inspector') setActiveTab('questions'); }, [place, activeTab]);
  return <aside id="question-panel" ref={panel} className="question-panel" aria-label="Вопросы, карта и поиск" hidden={!open}
    onKeyDown={(event) => { if (event.key === 'Escape') close(); }}>
    <div ref={resize} className="panel-resize" role="separator" aria-label="Ширина правой панели" aria-orientation="vertical"
      aria-controls="question-panel" tabIndex={narrow ? -1 : 0} />
    <header className="pane-heading question-heading">
      <div className="question-tabs" role="tablist" aria-label="Работа со снимком"
        onKeyDown={(event) => tabArrow(event, tabNames, activeTab, setActiveTab)}>
        {tabNames.map((name) => <button className="command" key={name} id={`${name}-tab`} type="button" role="tab"
          tabIndex={activeTab === name ? 0 : -1} aria-selected={activeTab === name} aria-controls={`${name}-content`}
          onClick={() => setActiveTab(name)}>{tabs[name]}</button>)}
      </div>
      <button className="command question-dismiss" type="button" onClick={close} title="Закрыть панель" aria-label="Закрыть панель"><Icon name="close" /></button>
    </header>
    <div id="inspector-content" className="question-tab-panel inspector-tab-panel" role="tabpanel" aria-labelledby="inspector-tab"
      hidden={!(open && activeTab === 'inspector' && place === 'right')}>
      <div id="inspector-slot" className="inspector-slot" role="region" aria-label="Описание выбранного файла" tabIndex={-1}>
        <p className="inspector-empty">Выберите файл или стрелку на графе импортов. Описание появится здесь.</p>
      </div>
    </div>
    <Questions {...{ snapshot, urls, openSource, selected }} active={open && activeTab === 'questions'} />
    <ProjectMap {...{ snapshot, urls, openSource }} active={open && activeTab === 'map'} />
    <Search {...{ snapshot, urls, openSource }} active={open && activeTab === 'search'} />
  </aside>;
}
