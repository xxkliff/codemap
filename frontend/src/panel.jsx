import { Icon } from './icons.jsx';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { requestJson, streamAnswer, tabArrow, withQuery } from './api.js';
import { ASK_EVENT } from './ask.js';
import { formatModelName, shortUnavailableReason } from './llm.js';
import { FrostComposer } from './frost-composer.jsx';
import { ActivityLog, upsertStep } from './activity-log.jsx';
import { SelectMenu, Tooltip } from './ui.jsx';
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
      <div className="question-user-row">
        <div className="question-user-bubble">{question}</div>
      </div>
      <div className="question-assistant-body">
        <p className="external-label">DeepWiki через MCP · ответ не проверен по строкам снимка</p>
        <p className="external-answer"><InlineCode text={answer} /></p>
        {url && <a className="command github-link" href={url} target="_blank" rel="noopener noreferrer">
          <span className="github-label">Открыть в DeepWiki</span><Icon name="external" /></a>}
        <details className="external-call">
          <summary>Как вызван MCP</summary>
          <p>Сервер: <code>{call.server}</code>, инструмент: <code>{call.tool}</code></p>
          <pre>{JSON.stringify(call.arguments, null, 2)}</pre>
        </details>
      </div>
    </article>
  ));
}

const STARTER_PROMPTS = [
  'Как устроена архитектура проекта?',
  'С какого файла лучше начать чтение?',
  'Где проверяются входные данные и ошибки?',
];

function Questions({ snapshot, urls, active, openSource, selected, graphDemo = false, llm = null }) {
  const [entries, setEntries] = useState(null);
  const [question, setQuestion] = useState('');
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [stage, setStage] = useState('');
  const [pending, setPending] = useState(false);
  const [liveTurn, setLiveTurn] = useState(null);
  const [wiki, setWiki] = useState([]);
  const [wikiPending, setWikiPending] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const body = useRef(null);
  const input = useRef(null);
  const send = useRef(null);
  const modelMenuRef = useRef(null);
  const modeMenuRef = useRef(null);
  const scrollRequested = useRef(false);
  const isNearBottom = useRef(true);
  const userExpandedRef = useRef(false);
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

  function handleBodyScroll() {
    const element = body.current;
    if (!element) return;
    isNearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 48;
  }

  useLayoutEffect(() => {
    if (!active || !body.current?.clientHeight) return;
    if (scrollRequested.current || isNearBottom.current) {
      body.current.scrollTop = body.current.scrollHeight;
      scrollRequested.current = false;
    }
  }, [entries, liveTurn, wiki, active]);

  async function askQuestion(rawValue, { focusInput = false } = {}) {
    const value = String(rawValue ?? '').trim();
    if (!value || loading || pending) return;
    setError('');
    setPending(true);
    setStage('searching');
    userExpandedRef.current = false;
    isNearBottom.current = true;
    scrollRequested.current = true;
    setLiveTurn({ question: value, startedAt: Date.now(), steps: [], expanded: false });
    const controller = new AbortController();
    request.current = controller;
    try {
      const data = await streamAnswer(
        urls.ask,
        { ...snapshot, question: value },
        setStage,
        controller.signal,
        (streamEvent) => {
          if (streamEvent.type === 'step') {
            setLiveTurn((previous) => (
              previous ? { ...previous, steps: upsertStep(previous.steps, streamEvent.step) } : previous
            ));
          }
        },
      );
      setLiveTurn(null);
      setEntries((previous) => [
        ...(previous ?? []),
        { ...data, question: value, defaultExpanded: userExpandedRef.current, fresh: true },
      ]);
      setQuestion('');
    } catch (err) {
      if (!controller.signal.aborted) {
        setLiveTurn(null);
        if (err.code === 'model_unavailable' || err.trace) {
          setEntries((previous) => [
            ...(previous ?? []),
            {
              id: `err-${Date.now()}`,
              question: value,
              answer: null,
              sources: [],
              status: err.code === 'model_unavailable' ? 'model_unavailable' : 'error',
              trace: err.trace ?? null,
              errorMessage: err.message,
              defaultExpanded: userExpandedRef.current,
              fresh: true,
            },
          ]);
        } else {
          setError(err.message);
        }
      }
    } finally {
      if (!controller.signal.aborted) {
        setStage('');
        setPending(false);
        if (focusInput && document.activeElement === document.body && input.current?.getClientRects().length) input.current.focus();
      }
    }
  }

  function submit(event) {
    event.preventDefault();
    askQuestion(question, { focusInput: document.activeElement === send.current });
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

  useLayoutEffect(() => {
    if (!graphDemo || !input.current) return;
    input.current.style.height = 'auto';
    input.current.style.height = `${Math.min(input.current.scrollHeight, 132)}px`;
  }, [question, graphDemo, active]);

  useEffect(() => {
    if (!modelMenuOpen && !modeMenuOpen) return;
    const outside = (event) => {
      if (modelMenuOpen && !modelMenuRef.current?.contains(event.target)) {
        setModelMenuOpen(false);
      }
      if (modeMenuOpen && !modeMenuRef.current?.contains(event.target)) {
        setModeMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [modelMenuOpen, modeMenuOpen]);

  const showClaudeEmpty = graphDemo && !loading && !loadError && entries?.length === 0 && !wiki.length && !liveTurn;
  const llmStatus = llm?.status ?? null;
  const activeProvider = llmStatus?.providers.find((item) => item.id === llmStatus.active) ?? null;
  const activeFormatted = activeProvider ? formatModelName(activeProvider.model) : null;
  const cloudProviders = llmStatus?.providers.filter((item) => item.id === 'cloud') ?? [];
  const localProviders = llmStatus?.providers.filter((item) => item.id === 'local') ?? [];
  const subscriptions = llmStatus?.providers.filter((item) => item.kind === 'subscription') ?? [];
  const thorough = llm?.thoroughPending ?? Boolean(llmStatus?.thorough);

  function toggleModelMenu() {
    const next = !modelMenuOpen;
    setModeMenuOpen(false);
    setModelMenuOpen(next);
    if (next) llm?.refresh();
  }

  function toggleModeMenu() {
    setModelMenuOpen(false);
    setModeMenuOpen(!modeMenuOpen);
  }

  async function selectProvider(id) {
    if (!llm || llm.busy) return;
    if (llmStatus?.active !== id && !await llm.change('PUT', { provider: id })) return;
    setModelMenuOpen(false);
  }

  async function selectMode(nextThorough) {
    if (!llm || llm.busy) return;
    if (thorough !== nextThorough && !await llm.change('PUT', { thorough: nextThorough })) return;
    setModeMenuOpen(false);
  }

  function openModelSettings() {
    const button = document.getElementById('workspace-model-settings');
    if (!button) return;
    setModelMenuOpen(false);
    button.focus();
    if (button.getAttribute('aria-expanded') === 'false') button.click();
  }

  function useStarter(prompt) {
    setQuestion(prompt);
    setError('');
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  }

  function handleComposerKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  function renderProviderItem(item) {
    const formatted = formatModelName(item.model);
    const isActive = llmStatus?.active === item.id;
    const reason = shortUnavailableReason(item);
    return (
      <button key={item.id} type="button" role="menuitemradio" aria-checked={isActive}
        className="popover-item" disabled={llm?.busy}
        title={item.detail}
        onClick={() => selectProvider(item.id)}>
        <Icon name={item.id === 'cloud' ? 'cloud' : 'diamond'} className="popover-item-icon" strokeWidth={1.5} />
        <span className="popover-item-body">
          <span className="popover-item-title">
            <span>{item.model ? formatted.full : item.title}</span>
            <i className="model-dot" data-ready={String(item.ready)} aria-hidden="true" />
          </span>
          {!item.ready && <span className="popover-item-warn">{reason}</span>}
        </span>
        {isActive && <Icon name="check" className="popover-check" strokeWidth={1.6} />}
      </button>
    );
  }

  return <div id="questions-content" className="question-tab-panel" role="tabpanel" aria-labelledby="questions-tab" hidden={!active}>
    <div ref={body} className="question-body" role="region" aria-label="История вопросов" tabIndex={0} onScroll={handleBodyScroll}>
      {(!graphDemo || loading) && (
        <p className="loading history-status" role="status">{loading
          ? 'Загружаем историю…'
          : entries?.length === 0 && !wiki.length && !liveTurn
            ? 'В этом снимке пока нет вопросов'
            : ''}</p>
      )}
      {showClaudeEmpty && (
        <div className="questions-empty">
          <p className="questions-empty-title">Что хотите узнать о репозитории?</p>
          <p className="questions-empty-hint">Ответ строится по коду со ссылками на строки.</p>
          <div className="questions-suggestions" role="group" aria-label="Примеры вопросов">
            {STARTER_PROMPTS.map((prompt) => (
              <button key={prompt} className="questions-suggestion" type="button" onClick={() => useStarter(prompt)}>
                <Icon name="arrowRight" className="suggestion-arrow" strokeWidth={1.5} />
                <span>{prompt}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {loadError && <><p className="error" role="alert">{loadError}</p>
        <button className="command" type="button" onClick={loadHistory} disabled={pending}>Повторить</button></>}
      <div className="question-entries">
        <HistoryEntries entries={entries ?? []} openSource={openSource} selected={selected}
          onRetry={(retryText) => askQuestion(retryText)} onOpenModelSettings={openModelSettings} />
        {liveTurn && (
          <article className="question-entry is-pending">
            <div className="question-user-row">
              <div className="question-user-bubble">{liveTurn.question}</div>
            </div>
            <div className="question-assistant-body">
              <ActivityLog
                steps={liveTurn.steps}
                running
                startedAt={liveTurn.startedAt}
                expanded={liveTurn.expanded}
                onToggle={(next) => {
                  userExpandedRef.current = next;
                  setLiveTurn((previous) => (previous ? { ...previous, expanded: next } : previous));
                }}
                openSource={openSource}
              />
            </div>
          </article>
        )}
        <WikiEntries entries={wiki} />
      </div>
    </div>
    <form className="question-form" onSubmit={submit}>
      {graphDemo ? (
        <>
          <label className="sr-only" htmlFor="code-question">Вопрос к текущему снимку</label>
          <FrostComposer>
            <textarea ref={input} id="code-question" name="question" rows={1} maxLength={500}
              autoComplete="off" enterKeyHint="send" required
              value={question} readOnly={pending || wikiPending}
              onChange={(event) => { setQuestion(event.target.value); if (error) setError(''); }}
              onKeyDown={handleComposerKeyDown}
              placeholder="Спросите о репозитории…" />
            <div className="composer-footer">
              <div className="composer-controls">
                {urls.llm && (
                  <>
                    <div className="composer-picker-wrap" ref={modelMenuRef} onKeyDown={(event) => {
                      if (event.key === 'Escape' && modelMenuOpen) {
                        event.stopPropagation();
                        setModelMenuOpen(false);
                        event.currentTarget.querySelector('.composer-picker')?.focus();
                      }
                    }}>
                      <button className="composer-picker" type="button"
                        aria-expanded={modelMenuOpen} aria-haspopup="menu" aria-controls="composer-model-menu"
                        title={activeProvider ? `${activeProvider.title}: ${activeProvider.model}${activeProvider.ready ? '' : ` — ${activeProvider.detail}`}` : 'Выбор модели'}
                        onClick={toggleModelMenu}>
                        <i className="model-dot" data-ready={activeProvider ? String(activeProvider.ready) : undefined} aria-hidden="true" />
                        <Icon name={activeProvider?.id === 'cloud' ? 'cloud' : 'diamond'} className="picker-icon" strokeWidth={1.5} />
                        <span className="picker-label">{activeProvider?.model ? activeFormatted.name : (activeProvider?.title ?? 'Модель')}</span>
                        <Icon name="chevronDown" className="picker-chevron" strokeWidth={1.5} />
                      </button>
                      {modelMenuOpen && (
                        <div id="composer-model-menu" className="composer-popover model-popover" role="menu" aria-label="Выбор модели">
                          <div className="popover-header">Модель</div>
                          {cloudProviders.length > 0 && (
                            <div className="popover-group">
                              <div className="popover-group-label">Облачные</div>
                              {cloudProviders.map(renderProviderItem)}
                            </div>
                          )}
                          {localProviders.length > 0 && (
                            <div className="popover-group">
                              <div className="popover-group-label">Локальные</div>
                              {localProviders.map(renderProviderItem)}
                            </div>
                          )}
                          {subscriptions.length > 0 && (
                            <div className="popover-group">
                              <div className="popover-group-label">Подписки</div>
                              {subscriptions.map(renderProviderItem)}
                            </div>
                          )}
                          {llm?.error && <p className="popover-error" role="alert">{llm.error}</p>}
                          <div className="popover-divider" role="separator" />
                          <button type="button" className="popover-item popover-settings-btn" onClick={openModelSettings}>
                            <Icon name="settings" className="popover-item-icon" strokeWidth={1.5} />
                            <span className="popover-item-body">
                              <span className="popover-item-title">Настройки моделей</span>
                            </span>
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="composer-picker-wrap" ref={modeMenuRef} onKeyDown={(event) => {
                      if (event.key === 'Escape' && modeMenuOpen) {
                        event.stopPropagation();
                        setModeMenuOpen(false);
                        event.currentTarget.querySelector('.composer-picker')?.focus();
                      }
                    }}>
                      <button className="composer-picker" type="button"
                        aria-expanded={modeMenuOpen} aria-haspopup="menu" aria-controls="composer-mode-menu"
                        title="Режим ответа: обычный или подробный анализ с планированием поиска"
                        onClick={toggleModeMenu}>
                        <Icon name="mode" className="picker-icon" strokeWidth={1.5} />
                        <span className="picker-label">{thorough ? 'Подробный' : 'Обычный'}</span>
                        <Icon name="chevronDown" className="picker-chevron" strokeWidth={1.5} />
                      </button>
                      {modeMenuOpen && (
                        <div id="composer-mode-menu" className="composer-popover mode-popover" role="menu" aria-label="Режим ответа">
                          <div className="popover-header">Режим ответа</div>
                          {llm?.error && <p className="popover-error" role="alert">{llm.error}</p>}
                          <button type="button" role="menuitemradio" aria-checked={!thorough}
                            className="popover-item" disabled={llm?.busy} onClick={() => selectMode(false)}>
                            <span className="popover-item-body">
                              <span className="popover-item-title">Обычный</span>
                              <span className="popover-item-sub">Быстрые ответы по репозиторию.</span>
                            </span>
                            {!thorough && <Icon name="check" className="popover-check" strokeWidth={1.6} />}
                          </button>
                          <button type="button" role="menuitemradio" aria-checked={thorough}
                            className="popover-item" disabled={llm?.busy} onClick={() => selectMode(true)}>
                            <span className="popover-item-body">
                              <span className="popover-item-title">Подробный</span>
                              <span className="popover-item-sub">Углублённый анализ с планированием поиска и памятью диалога.</span>
                            </span>
                            {thorough && <Icon name="check" className="popover-check" strokeWidth={1.6} />}
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
              <div className="composer-actions">
                <Tooltip content="Внешний MCP-сервер DeepWiki (не проверяется по строкам снимка)" side="top">
                  <button className="command composer-wiki" type="button" onClick={askWiki}
                    disabled={loading || pending || wikiPending}>
                    DeepWiki
                  </button>
                </Tooltip>
                <Tooltip content="Спросить по коду" shortcut="Enter" side="top">
                  <button ref={send} className="composer-send" type="submit"
                    disabled={loading || pending || wikiPending || !question.trim()}
                    aria-label="Спросить по коду репозитория">
                    <Icon name="arrowUp" strokeWidth={1.75} />
                  </button>
                </Tooltip>
              </div>
            </div>
          </FrostComposer>
        </>
      ) : (
        <>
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
        </>
      )}
      <p className="loading question-status" role="status">{wikiPending ? 'Спрашиваем DeepWiki через MCP…' : (!liveTurn ? stages[stage] : '')}</p>
      {error && <p className="error question-error" role="alert"><ErrorText text={error} /></p>}
    </form>
  </div>;
}

function ProjectMap({ snapshot, urls, active, openSource, graphDemo = false, roles = null }) {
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

  async function loadMap(nextMethod) {
    setMapError('');
    setMapStatus(nextMethod === 'GET' ? 'Загружаем карту…' : 'Строим карту…');
    setMethod(nextMethod);
    try {
      const request = nextMethod === 'GET' ? requestJson(withQuery(urls.map, snapshot))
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
  const hasMapGroups = Boolean(groups?.length);
  if (graphDemo) {
    return <div id="map-content" className="question-tab-panel" role="tabpanel" aria-labelledby="map-tab" hidden={!active}>
      <div className="map-header">
        <div className="map-header-text">
          <h2 className="map-header-title">Карта репозитория</h2>
          <span className="map-header-sub">
            {mapStatus || (hasMapGroups ? 'Структура и путеводитель' : 'Путеводитель по коду')}
          </span>
        </div>
        {hasMapGroups ? (
          <Tooltip content="Обновить карту" side="left">
            <button ref={action} className="command map-refresh-btn" type="button"
              aria-label="Обновить карту" disabled={Boolean(mapStatus)}
              onClick={() => { if (!mapStatus) loadMap('POST'); }}>
              <Icon name="refresh" strokeWidth={1.5} />
            </button>
          </Tooltip>
        ) : (
          <button ref={action} className="command map-build-btn" type="button"
            disabled={Boolean(mapStatus)}
            onClick={() => { if (!mapStatus) loadMap(mapError ? method : 'POST'); }}>
            {mapError ? 'Повторить' : mapStatus === 'Строим карту…' ? 'Строим…' : 'Построить карту'}
          </button>
        )}
      </div>
      <div ref={body} className="question-body map-body" role="region" aria-label="Карта репозитория" tabIndex={0}>
        {mapError && <p className="error map-inline-error" role="alert">{mapError}</p>}
        {guideError && (
          <div className="map-inline-error">
            <p className="error" role="alert">{guideError}</p>
            <button className="command" type="button" onClick={loadGuide}>Повторить</button>
          </div>
        )}
        {guideStatus && !guide && <p className="map-quiet-status" role="status">{guideStatus}</p>}
        {noGuide && <p className="map-quiet-status">В снимке нет Python-файлов для путеводителя.</p>}
        {guide && <div className="map-sections"><GuideResults guide={guide} openSource={openSource} graphDemo roles={roles} /></div>}
        {hasMapGroups && (
          <div className="map-sections map-ai-sections">
            <MapEntries groups={groups} openSource={openSource} graphDemo roles={roles} />
          </div>
        )}
      </div>
    </div>;
  }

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

const SEARCH_MODES = [
  { value: 'semantic', label: 'По смыслу', description: 'Поиск по описанию задачи на естественном языке', icon: 'sparkles' },
  { value: 'text', label: 'По словам', description: 'Точные совпадения имён, строк и фрагментов кода', icon: 'textSearch' },
  { value: 'hybrid', label: 'Комбинированный', description: 'Совмещает поиск по словам и по смыслу', icon: 'layers' },
  { value: 'graph', label: 'С учётом связей', description: 'Комбинированный поиск с учётом импортов между модулями', icon: 'network' },
];

function Search({ snapshot, urls, active, openSource, graphDemo = false, roles = null }) {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState('semantic');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const body = useRef(null);
  const inputRef = useRef(null);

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
    status = result.fallback ? `Смысловой поиск недоступен. Показаны результаты по словам. ${count}` : count;
  }

  if (graphDemo) {
    return <div id="search-content" className="question-tab-panel search-tab-panel" role="tabpanel" aria-labelledby="search-tab" hidden={!active}>
      <form className="search-panel-form" onSubmit={submit}>
        <label className="sr-only" htmlFor="code-search">Поиск по коду</label>
        <div className="search-input-box">
          <Icon name="search" className="search-input-icon" strokeWidth={1.5} />
          <input ref={inputRef} id="code-search" name="query" type="text" maxLength={500} value={query} required
            placeholder="Проверка входных данных…" autoComplete="off" spellCheck={false}
            onChange={(event) => { setQuery(event.target.value); if (error) setError(''); }} />
          {query && (
            <button type="button" className="search-clear-btn" aria-label="Очистить запрос"
              onClick={() => { setQuery(''); setResult(null); setError(''); inputRef.current?.focus(); }}>
              <Icon name="close" strokeWidth={1.5} />
            </button>
          )}
        </div>
        <div className="search-controls-row">
          <SelectMenu
            id="search-mode"
            value={mode}
            options={SEARCH_MODES}
            onChange={setMode}
            ariaLabel="Режим поиска"
            minWidth={260}
            className="search-mode-select"
          />
          <button className="command search-submit-btn" type="submit" disabled={pending || !query.trim()}>
            {pending ? 'Поиск…' : 'Найти'}
          </button>
        </div>
      </form>
      <div ref={body} className="question-body search-body" role="region" aria-label="Результаты поиска" tabIndex={0}>
        {!pending && !result && !error && (
          <div className="search-empty">
            <p className="search-empty-title">Поиск по коду репозитория</p>
            <p className="search-empty-hint">Введите имя функции, строку или опишите задачу своими словами.</p>
          </div>
        )}
        {pending && <p className="search-quiet-status" role="status">Ищем фрагменты…</p>}
        {!pending && result?.fallback && (
          <p className="search-fallback-banner" role="status">
            Смысловой поиск сейчас недоступен — показаны совпадения по словам.
          </p>
        )}
        {!pending && result && (
          <p className="search-count-status" role="status">
            {result.hits.length ? `Найдено фрагментов: ${result.hits.length}` : 'Совпадений не найдено. Попробуйте другой запрос или режим «По словам».'}
          </p>
        )}
        {result?.also_searched?.length > 0 && (
          <p className="search-also">Связанные термины: <code>{result.also_searched.join(', ')}</code></p>
        )}
        {error && <p className="error search-error" role="alert">{error}</p>}
        {result?.hits?.length > 0 && (
          <ul className="search-results-list" aria-label="Найденные фрагменты" role="list">
            <SearchResults hits={result.hits} openSource={openSource} graphDemo roles={roles} />
          </ul>
        )}
      </div>
    </div>;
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

export function AssistantPanel({ snapshot, urls, open, activeTab, setActiveTab, close, openSource, panel, resize, narrow, selected, graphDemo = false, llm = null, roles = null }) {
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
      {graphDemo ? (
        <Tooltip content="Скрыть правую панель" side="bottom">
          <button className="command question-dismiss" type="button" onClick={close} aria-label="Скрыть правую панель"><Icon name="close" /></button>
        </Tooltip>
      ) : (
        <button className="command question-dismiss" type="button" onClick={close} title="Закрыть панель" aria-label="Закрыть панель"><Icon name="close" /></button>
      )}
    </header>
    <div id="inspector-content" className="question-tab-panel inspector-tab-panel" role="tabpanel" aria-labelledby="inspector-tab"
      hidden={!(open && activeTab === 'inspector' && place === 'right')}>
      <div id="inspector-slot" className="inspector-slot" role="region" aria-label="Описание выбранного файла" tabIndex={-1}>
        <p className="inspector-empty">Выберите файл или стрелку на графе импортов. Описание появится здесь.</p>
      </div>
    </div>
    <Questions {...{ snapshot, urls, openSource, selected, graphDemo, llm }} active={open && activeTab === 'questions'} />
    <ProjectMap {...{ snapshot, urls, openSource, graphDemo, roles }} active={open && activeTab === 'map'} />
    <Search {...{ snapshot, urls, openSource, graphDemo, roles }} active={open && activeTab === 'search'} />
  </aside>;
}
