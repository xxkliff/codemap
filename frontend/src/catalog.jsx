import { useEffect, useRef, useState } from 'react';
import { requestJson, withQuery } from './api.js';
import { Icon } from './icons.jsx';
import { ThemeToggle } from './theme.jsx';
import { Tooltip } from './ui.jsx';
import { ModelPicker, ModelSwitch } from './model-switch.jsx';
import { clearHistory, forgetRepository } from './history.js';

const stages = {
  queued: 'Ожидаем начала импорта…', cloning: 'Получаем снимок репозитория…',
  reading: 'Читаем исходные файлы…', saving: 'Сохраняем снимок…',
};

const whenOpened = (time, month = 'long') => new Date(time).toLocaleString('ru-RU', { day: 'numeric', month, hour: '2-digit', minute: '2-digit' });

const examples = ['pallets/click', 'octocat/hello-world'];

function Catalog({ view, openSnapshot, onCatalog, focusDisclosure, pending, setPending, recent, setRecent, start }) {
  const [url, setUrl] = useState(view.initialImport.url);
  const field = useRef(null);
  const [error, setError] = useState(view.initialImport.message);
  const [progress, setProgress] = useState('');
  const [opening, setOpening] = useState(null);
  const [confirming, setConfirming] = useState(null);
  const confirmationCancel = useRef(null);
  useEffect(() => { if (confirming) confirmationCancel.current?.focus(); }, [confirming]);

  async function importRepository(input) {
    if (pending) return;
    setError('');
    setPending(true);
    setProgress(stages.queued);
    try {
      const result = await requestJson(view.urls.jobs, { method: 'POST', body: { url: input } });
      let job = result.data;
      while (job.stage !== 'ready' && job.stage !== 'failed') {
        if (!stages[job.stage] || !result.location) throw new Error('Не удалось проверить состояние импорта.');
        setProgress(stages[job.stage]);
        await new Promise((resolve) => setTimeout(resolve, 500));
        job = (await requestJson(result.location)).data;
      }
      if (job.stage === 'failed') throw new Error(job.message);
      await openSnapshot({ repository: job.repository, sha: job.sha }, setProgress);
      setUrl('');
    } catch (error) {
      setError(error.message);
      focusDisclosure();
    } finally {
      setPending(false);
      setProgress('');
    }
  }

  async function open(item) {
    if (pending) return;
    setError('');
    setPending(true);
    setProgress('Открываем проект…');
    try { await openSnapshot({ repository: item.repository, sha: item.sha }, setProgress); }
    catch (error) { setError(error.message); }
    finally { setPending(false); setProgress(''); }
  }

  async function remove(item) {
    setError('');
    try {
      const target = withQuery(view.urls.remove, { repository: item.repository, sha: item.sha });
      await requestJson(target, { method: 'DELETE' });
      const { data } = await requestJson(view.urls.workspace);
      onCatalog(data);
      setConfirming(null);
    } catch (error) { setError(error.message); }
  }

  // A remembered repository opens from its saved snapshot when there is one, otherwise it is imported again.
  function reopen(repository) {
    setOpening(repository);
    const saved = view.catalog.find((item) => item.repository === repository);
    if (saved) open(saved);
    else importRepository(`https://github.com/${repository}`);
  }

  const maxMiB = Math.round(view.limits.bytes / 1_000_000);
  // On the start page the history already opens the saved snapshots of its repositories.
  const snapshots = start ? view.catalog.filter((item) => !recent.some((entry) => entry.repository === item.repository)) : view.catalog;
  const lists = <>
    {recent.length > 0 && <section className="snapshot-catalog history-list" aria-labelledby="history-title">
      <div className="snapshot-catalog-heading">
        <h2 id="history-title">Недавние репозитории</h2>
        <button className="command" type="button" onClick={() => setRecent(clearHistory())}>Очистить</button>
      </div>
      <ul role="list">{recent.map((item) => {
        const current = item.repository === view.snapshot?.repository;
        const saved = view.catalog.some((entry) => entry.repository === item.repository);
        return <li className="history-row" key={item.repository} data-pending={pending && opening === item.repository ? '' : undefined}>
          {current ? <span className="snapshot-open" aria-current="true"><span>{item.repository}</span></span>
            : <button className="command snapshot-open" type="button" disabled={pending} onClick={() => reopen(item.repository)}
                title={saved ? 'Открыть сохранённый снимок' : 'Снимка нет: репозиторий будет загружен заново'}>
                <span>{item.repository}</span>{!start && <span className="history-state">{saved ? '' : 'загрузить заново'}</span>}
              </button>}
          <span className="history-when">{whenOpened(item.openedAt, start ? 'short' : 'long')}{start && !saved && ' · загрузить заново'}</span>
          <button className="command history-remove" type="button" aria-label={`Убрать ${item.repository} из истории`} title="Убрать из истории"
            onClick={() => setRecent(forgetRepository(item.repository))}>{start ? <Icon name="close" /> : 'Убрать'}</button>
        </li>;
      })}</ul>
    </section>}
    {snapshots.length > 0 && <section className="snapshot-catalog" aria-labelledby="snapshot-catalog-title">
      <div className="snapshot-catalog-heading">
        <h2 id="snapshot-catalog-title">Сохранённые снимки</h2>
        {view.snapshot && <button className="command" type="button" disabled={pending}
          onClick={() => importRepository(`https://github.com/${view.snapshot.repository}`)}>Обновить текущий</button>}
      </div>
      <ul role="list">{snapshots.map((item) => {
        const key = `${item.repository}@${item.sha}`;
        return <li className="snapshot-row" key={key}>
          {item.active && view.snapshot ? <span className="snapshot-open" aria-current="true"><span>{item.repository}</span><code>{item.sha.slice(0, 7)}</code></span>
            : <button className="command snapshot-open" type="button" title={item.sha} onClick={() => open(item)}>
                <span>{item.repository}</span><code>{item.sha.slice(0, 7)}</code>
              </button>}
          {!item.active && view.urls.remove && (confirming === key
            ? <div className="snapshot-confirm" role="group" aria-label={`Удалить снимок ${item.repository}?`}>
                <span>Удалить снимок, его историю и карту?</span>
                <button ref={confirmationCancel} className="command" type="button" onClick={() => setConfirming(null)}>Отмена</button>
                <button className="command" type="button" onClick={() => remove(item)}>Удалить снимок</button>
              </div>
            : <button className="command" type="button" onClick={() => setConfirming(key)}
                aria-label={`Удалить снимок ${item.repository} ${item.sha.slice(0, 7)}`}>Удалить</button>)}
        </li>;
      })}</ul>
    </section>}
  </>;
  const panel = <div className="import-panel">
    <form className="import-form" onSubmit={(event) => { event.preventDefault(); setOpening(null); importRepository(url); }}
      aria-busy={pending || undefined}>
      <label htmlFor="repo-url">URL репозитория GitHub</label>
      <div className="form-row">
        <input id="repo-url" ref={field} name="url" type="url" maxLength={300} spellCheck={false} autoComplete="off"
          placeholder="https://github.com/owner/repo" value={url} onChange={(event) => setUrl(event.target.value)}
          aria-describedby="import-hint" required />
        <button className="import-button" type="submit" disabled={pending}>Импортировать</button>
      </div>
      <p id="import-hint" className="hint">
        {!start && <span>Пример <code>https://github.com/pallets/click</code></span>}
        <span>До {view.limits.files.toLocaleString('ru-RU')} файлов, {view.limits.lines.toLocaleString('ru-RU')} строк и {maxMiB} МБ текста</span>
      </p>
    </form>
    {start && <div className="start-examples">
      <span>Попробуйте на примере:</span>
      {examples.map((name) => <button key={name} className="command example-repository" type="button" disabled={pending}
        onClick={() => { setUrl(`https://github.com/${name}`); setError(''); field.current?.focus(); }}>{name}</button>)}
    </div>}
    {error && <p className="error" role="alert">{error}</p>}
    <p className="loading import-status" role="status">{progress}</p>
    {!start && lists}
  </div>;
  return start ? <>
    {panel}
    {(recent.length > 0 || snapshots.length > 0) && <aside className="start-history">{lists}</aside>}
  </> : panel;
}

function Commit({ sha, quiet = false }) {
  const [copied, setCopied] = useState(false);
  const [fallback, setFallback] = useState(false);
  const fallbackInput = useRef(null);
  const trigger = useRef(null);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => { if (fallback) { fallbackInput.current.focus(); fallbackInput.current.select(); } }, [fallback]);

  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(sha);
      setFallback(false);
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), 2400);
    } catch { setFallback(true); }
  }

  return <div className={`commit${quiet ? ' is-quiet' : ''}`}>
    {quiet ? (
      <Tooltip content={copied ? 'Скопировано' : 'Скопировать SHA'} side="bottom">
        <button ref={trigger} className="command copy-sha" type="button" aria-label="Скопировать SHA"
          data-sha={sha} data-copied={copied ? '' : undefined} onClick={copy}>
          <code>{sha.slice(0, 7)}</code>
          <Icon name="copy" className="copy-icon" /><Icon name="check" className="copied-icon" />
        </button>
      </Tooltip>
    ) : (
      <button ref={trigger} className="command copy-sha" type="button" aria-label="Копировать SHA"
        title="Копировать полный SHA"
        data-sha={sha} data-copied={copied ? '' : undefined} onClick={copy}>
        <span className="commit-label" aria-hidden="true">SHA</span><code>{sha.slice(0, 7)}</code>
        <Icon name="copy" className="copy-icon" /><Icon name="check" className="copied-icon" />
      </button>
    )}
    <div className="copy-feedback">
      <p className="copy-status" role="status">{copied ? 'Полный SHA скопирован.' : fallback ? 'Скопируйте полный SHA из поля.' : ''}</p>
      <div className="sha-fallback" hidden={!fallback}>
        <label htmlFor="full-sha">Полный SHA</label>
        <input id="full-sha" ref={fallbackInput} value={sha} readOnly onKeyDown={(event) => {
          if (event.key === 'Escape') { setFallback(false); trigger.current.focus(); }
        }} />
      </div>
    </div>
  </div>;
}

export function Header({ view, openSnapshot, onCatalog, panelOpen, openPanel, panelTrigger, disclosure, pending, setPending, recent, setRecent, graphDemo = false, treeOpen = true, onToggleTree, onTogglePanel, graphTheme = 'zed', onGraphTheme, llm }) {
  const { snapshot } = view;
  const focusDisclosure = () => { if (disclosure.current) disclosure.current.open = true; };
  const catalog = <Catalog {...{ view, openSnapshot, onCatalog, focusDisclosure, pending, setPending, recent, setRecent }} start={!snapshot} />;
  if (!snapshot) return <section className="repository-panel empty start-screen" aria-labelledby="empty-title">
    <header className="panel-heading">
      <span className="brand">CodeMap</span>
      <ThemeToggle />
    </header>
    <div className="start-layout">
      <div className="start-intro">
        <h1 id="empty-title">Разберитесь в незнакомом Python‑репозитории</h1>
        <p>CodeMap покажет, откуда начинать читать, как файлы зависят друг от друга, и ответит на вопросы со ссылками на строки кода.</p>
      </div>
      {catalog}
      <ModelPicker urls={view.urls} />
      <section className="start-steps" aria-labelledby="steps-title">
        <h2 id="steps-title">Как это работает</h2>
        <ol>
          <li><strong>Вставьте ссылку</strong><span>CodeMap скачает снимок репозитория и прочитает файлы.</span></li>
          <li><strong>Откроется обзор</strong><span>Что делает проект, с чего начать, какие файлы главные.</span></li>
          <li><strong>Читайте и спрашивайте</strong><span>Граф, ход выполнения и вопросы к ИИ со ссылками на код.</span></li>
        </ol>
      </section>
    </div>
  </section>;

  const [owner, repo] = snapshot.repository.split('/');
  if (graphDemo) return <section className="repository-panel" aria-labelledby="repository-title">
    <header className="panel-heading graph-titlebar">
      <div className="titlebar-left">
        <details className="repository-switch" ref={disclosure} onKeyDown={(event) => {
          if (event.key !== 'Escape' || !event.currentTarget.open) return;
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary').focus();
        }}>
          <summary className="command switch-trigger repo-switch-trigger"
            aria-label={`Сменить репозиторий (${snapshot.repository})`}
            title="Сменить или импортировать репозиторий">
            <span id="repository-title" role="heading" aria-level="1" className="repo-title" title={snapshot.repository}>
              <span className="repository-owner">{owner}/</span><span className="repository-name">{repo}</span>
            </span>
            <Icon name="chevronDown" className="switch-chevron" strokeWidth={1.5} />
          </summary>
          {catalog}
        </details>
        <Commit key={snapshot.sha} sha={snapshot.sha} quiet />
      </div>
      <div className="titlebar-right">
        <Tooltip content={treeOpen ? 'Скрыть дерево файлов' : 'Показать дерево файлов'} side="bottom">
          <button className="command toolbar-icon-btn" type="button"
            aria-pressed={treeOpen}
            aria-label={treeOpen ? 'Скрыть дерево файлов' : 'Показать дерево файлов'}
            onClick={onToggleTree}>
            <Icon name="sidebarLeft" strokeWidth={1.5} />
          </button>
        </Tooltip>
        <Tooltip content={panelOpen ? 'Скрыть правую панель' : 'Показать правую панель'} side="bottom">
          <button className="command toolbar-icon-btn question-trigger" ref={panelTrigger} type="button"
            aria-controls="question-panel" aria-expanded={panelOpen} aria-pressed={panelOpen}
            aria-label={panelOpen ? 'Скрыть правую панель' : 'Показать правую панель'}
            onClick={onTogglePanel}>
            <Icon name="sidebarRight" strokeWidth={1.5} />
          </button>
        </Tooltip>
        <span className="titlebar-sep" aria-hidden="true" />
        <ModelSwitch urls={view.urls} model={llm} compact />
        <ThemeToggle graphDemo graphTheme={graphTheme} onGraphTheme={onGraphTheme} />
      </div>
    </header>
  </section>;

  return <section className="repository-panel" aria-labelledby="repository-title">
    <header className="panel-heading">
      <div className="repository-identity">
        <h1 id="repository-title" title={snapshot.repository}><span className="repository-owner">{owner}/</span>{repo}</h1>
        <span className="brand">CodeMap</span>
      </div>
      <Commit key={snapshot.sha} sha={snapshot.sha} />
      <details className="repository-switch" ref={disclosure} onKeyDown={(event) => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return;
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary').focus();
      }}>
        <summary className="command switch-trigger" aria-label="Сменить репозиторий">
          <span>Сменить<span className="switch-label-detail"> репозиторий</span></span><Icon name="chevron" className="switch-chevron" />
        </summary>
        {catalog}
      </details>
      <button className="command question-trigger" ref={panelTrigger} type="button" aria-controls="question-panel"
        aria-expanded={panelOpen} onClick={openPanel}><Icon name="panel" /><span>Карта и вопросы</span></button>
      <ModelSwitch urls={view.urls} model={llm} />
      <ThemeToggle />
    </header>
  </section>;
}
