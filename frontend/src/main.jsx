import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { requestJson, withQuery } from './api.js';
import { Header } from './catalog.jsx';
import { shortUnavailableReason } from './llm.js';
import { AssistantPanel } from './panel.jsx';
import { Workbench } from './workbench.jsx';
import { loadHistory, rememberRepository } from './history.js';
import { ASK_EVENT } from './ask.js';
import { REVEAL_EVENT } from '../../codemap/static/inspector-place.mjs';
import { plural } from '../../codemap/static/dependency-layers.mjs';
import { mountSplitter } from '../../codemap/static/splitter.mjs';

const narrowViewport = matchMedia('(max-width: 60rem)');

const VIEWS = ['overview', 'route', 'graph', 'flow'];

// A page without a chosen file opens on the overview; a link to a file opens the code.
function currentCenter() {
  const query = new URLSearchParams(location.search);
  const mode = query.get('view');
  if (VIEWS.includes(mode)) return mode;
  return query.get('file') || mode ? 'code' : 'overview';
}

function App({ initial }) {
  const [view, setView] = useState(initial);
  const [narrow, setNarrow] = useState(narrowViewport.matches);
  const [panelOpen, setPanelOpen] = useState(!narrowViewport.matches);
  const [treeOpen, setTreeOpen] = useState(true);
  const [graphTheme, setGraphTheme] = useState('zed');
  const [graphStats, setGraphStats] = useState(null);
  const [graphSelectedPath, setGraphSelectedPath] = useState('');
  const [graphRoles, setGraphRoles] = useState(null);
  const [llmStatus, setLlmStatus] = useState(null);
  const [llmBusy, setLlmBusy] = useState(false);
  const [llmError, setLlmError] = useState('');
  const [activeTab, setActiveTab] = useState('questions');
  const [center, setCenter] = useState(currentCenter);
  const [mobileView, setMobileView] = useState(initial.mobileView);
  const [error, setError] = useState('');
  const [recent, setRecent] = useState(loadHistory);
  const [pendingImport, setPendingImport] = useState(false);
  const snapshot = useMemo(() => view.snapshot && ({ repository: view.snapshot.repository, sha: view.snapshot.sha }),
    [view.snapshot?.repository, view.snapshot?.sha]);
  const snapshotKey = snapshot ? `${snapshot.repository}@${snapshot.sha}` : '';
  const panelTrigger = useRef(null);
  const panel = useRef(null);
  const resize = useRef(null);
  const splitter = useRef(null);
  const source = useRef(null);
  const disclosure = useRef(null);
  const sourceReturn = useRef(null);
  const navigation = useRef(null);
  const focusSource = useRef(false);
  const currentView = useRef(view);
  currentView.current = view;

  useEffect(() => {
    const update = (event) => setNarrow(event.matches);
    narrowViewport.addEventListener('change', update);
    return () => narrowViewport.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    const handle = resize.current;
    const workspace = handle?.closest('.workspace');
    if (!handle || !workspace) return;
    const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize);
    splitter.current = mountSplitter(handle, {
      axis: 'x', sign: -1, label: 'Ширина правой панели', storageKey: 'codemap.panel-width',
      minimum: () => Math.round(19 * rem()),
      maximum: () => Math.floor(Math.min(38 * rem(), innerWidth * .45)),
      current: () => Math.round(handle.parentElement.getBoundingClientRect().width),
      fallback: () => Math.round(24 * rem()),
      strip: 14,
      apply: (size) => (size === null ? workspace.style.removeProperty('--question-width') : workspace.style.setProperty('--question-width', `${size}px`)),
      // The canvas is given its widest size for the whole drag: it is cleared once, and the frame only uncovers or covers it.
      onDragStart: () => {
        const { width, height } = workspace.querySelector('.graph-canvas')?.getBoundingClientRect() ?? {};
        if (width && height) {
          workspace.style.setProperty('--graph-drag-width', `${Math.max(width, innerWidth)}px`);
          workspace.style.setProperty('--graph-drag-height', `${height}px`);
        }
      },
      onDragEnd: () => {
        workspace.style.removeProperty('--graph-drag-width');
        workspace.style.removeProperty('--graph-drag-height');
      },
    });
    return () => { splitter.current?.destroy(); splitter.current = null; };
  }, [snapshotKey]);

  // The inspector sits in the right panel: show it when a file or an arrow is selected (not over the graph on a phone).
  useEffect(() => {
    function reveal() {
      if (narrowViewport.matches) return;
      setActiveTab('inspector');
      setPanelOpen(true);
      splitter.current?.expand();
    }
    window.addEventListener(REVEAL_EVENT, reveal);
    return () => window.removeEventListener(REVEAL_EVENT, reveal);
  }, []);

  // A question suggested on the overview opens the assistant with the text in its field.
  useEffect(() => {
    function ask() {
      setActiveTab('questions');
      setPanelOpen(true);
      splitter.current?.expand();
      requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById('code-question')?.focus({ preventScroll: true })));
    }
    window.addEventListener(ASK_EVENT, ask);
    return () => window.removeEventListener(ASK_EVENT, ask);
  }, []);

  useEffect(() => {
    if (snapshot) setRecent(rememberRepository(snapshot.repository));
  }, [snapshot?.repository]);

  useEffect(() => {
    document.title = snapshot ? `${snapshot.repository} — CodeMap` : 'CodeMap';
    setGraphSelectedPath('');
  }, [snapshotKey]);

  useLayoutEffect(() => {
    if (focusSource.current) {
      focusSource.current = false;
      const target = source.current ?? document.querySelector('.file-view .github-link');
      target?.focus({ preventScroll: true });
    }
  }, [view.selected, center, mobileView, panelOpen]);

  function openPanel() {
    if (disclosure.current) disclosure.current.open = false;
    setPanelOpen(true);
    splitter.current?.expand();
    requestAnimationFrame(() => {
      const recent = sourceReturn.current;
      sourceReturn.current = null;
      const targets = { inspector: '#inspector-tab', questions: '#code-question', map: '#map-tab', search: '#code-search' };
      if (recent?.isConnected && recent.getClientRects().length) recent.focus({ preventScroll: true });
      else panel.current?.querySelector(targets[activeTab])?.focus({ preventScroll: true });
    });
  }

  function closePanel() {
    sourceReturn.current = null;
    setPanelOpen(false);
    panelTrigger.current?.focus({ preventScroll: true });
  }

  function togglePanel() {
    if (panelOpen) closePanel();
    else openPanel();
  }

  function toggleTree() {
    setTreeOpen((current) => !current);
  }

  async function requestLlm(method, body) {
    const url = currentView.current.urls?.llm;
    if (!url) return null;
    setLlmBusy(true);
    setLlmError('');
    try {
      const { data } = await requestJson(url, { method, body });
      setLlmStatus(data);
      return data;
    } catch (problem) {
      setLlmError(problem.message);
      return null;
    } finally {
      setLlmBusy(false);
    }
  }

  useEffect(() => {
    if (view.urls?.llm) requestLlm('GET');
  }, [view.urls?.llm]);

  const llm = useMemo(() => ({
    status: llmStatus,
    busy: llmBusy,
    error: llmError,
    refresh: () => requestLlm('GET'),
    update: (body) => requestLlm('PUT', body),
  }), [llmStatus, llmBusy, llmError]);

  function routeFor(params) {
    return withQuery(view.urls.index, { ...snapshot, file: view.selected?.path, ...params });
  }

  function selectCenter(mode) {
    if (mode === center) return;
    setCenter(mode);
    setError('');
    const range = view.selected?.range;
    history.pushState(null, '', routeFor({
      view: VIEWS.includes(mode) ? mode : mobileView === 'tree' ? 'tree' : null,
      start_line: range?.[0], end_line: range?.[1],
    }));
  }

  function showTree() {
    setMobileView('tree');
    history.pushState(null, '', routeFor({ view: 'tree' }));
    requestAnimationFrame(() => document.querySelector('.tree-link[aria-current="page"]')?.focus({ preventScroll: true }));
  }

  async function readPage(href) {
    navigation.current?.abort();
    const controller = new AbortController();
    navigation.current = controller;
    const target = new URL(currentView.current.urls.workspace);
    target.search = new URL(href, location.href).search;
    const { data } = await requestJson(target, { signal: controller.signal });
    return controller.signal.aborted ? null : data;
  }

  async function openFile(href, link) {
    setError('');
    try {
      const data = await readPage(href);
      if (!data) return;
      history.pushState(null, '', href);
      setView(data);
      setCenter('code');
      setMobileView('file');
      focusSource.current = true;
      if (narrowViewport.matches && panelOpen) {
        sourceReturn.current = link;
        setPanelOpen(false);
      }
    } catch (error) { if (error.name !== 'AbortError') setError(error.message); }
  }

  useEffect(() => {
    async function back() {
      setError('');
      try {
        const data = await readPage(location.href);
        if (!data) return;
        setView(data);
        setMobileView(data.mobileView);
        setCenter(currentCenter());
      } catch (error) { if (error.name !== 'AbortError') setError(error.message); }
    }
    window.addEventListener('popstate', back);
    return () => { window.removeEventListener('popstate', back); navigation.current?.abort(); };
  }, []);

  async function openSnapshot(item, report = () => {}) {
    navigation.current?.abort();
    const { data } = await requestJson(view.urls.open, { method: 'POST', body: item });
    // The AI reads the whole project first: the person gets in only when the names, roles and groups of the graph are ready.
    // When it cannot answer (no model, no key, an error), the project opens all the same.
    if (view.urls.overview) {
      report('Разбираем проект…');
      await requestJson(withQuery(view.urls.overview, item)).catch(() => {});
    }
    if (disclosure.current) disclosure.current.open = false;
    history.pushState(null, '', withQuery(view.urls.index, item));
    setView(data);
    setMobileView('tree');
    setActiveTab('questions');
    setCenter('overview');
    setError('');
    setPanelOpen(!narrowViewport.matches);
    sourceReturn.current = null;
  }

  const graphDemo = Boolean(snapshot) && center === 'graph';
  const activeProvider = llmStatus?.providers.find((item) => item.id === llmStatus.active);
  const connText = !activeProvider
    ? 'Подключение…'
    : activeProvider.ready
      ? `${activeProvider.id === 'cloud' ? 'Облако' : 'Локально'} · ${activeProvider.model}`
      : shortUnavailableReason(activeProvider);
  return <main className={`workspace${snapshot ? '' : ' workspace-empty'}`} data-mobile-view={mobileView} data-center-view={center}
    data-graph-theme={graphDemo ? graphTheme : undefined}
    data-tree-collapsed={graphDemo && !treeOpen ? 'true' : undefined}>
    <Header {...{ view, openSnapshot, panelOpen, openPanel, panelTrigger, disclosure, graphDemo, treeOpen, graphTheme }}
      onGraphTheme={setGraphTheme}
      onToggleTree={toggleTree} onTogglePanel={togglePanel}
      pending={pendingImport} recent={recent} setRecent={setRecent}
      setPending={setPendingImport} onCatalog={(data) => setView((current) => ({ ...current, catalog: data.catalog }))} />
    {snapshot && <>
      <Workbench key={`workbench:${snapshotKey}`} {...{ view, snapshot, center, selectCenter, openFile, showTree, source, error, graphDemo, treeOpen, graphSelectedPath }}
        onGraphStats={setGraphStats} onSelectGraphPath={setGraphSelectedPath} onGraphRoles={setGraphRoles} />
      <AssistantPanel key={`panel:${snapshotKey}`} {...{ snapshot, activeTab, setActiveTab, panel, resize, narrow, graphDemo, llm }} urls={view.urls}
        selected={view.selected} open={panelOpen} close={closePanel} openSource={openFile} roles={graphRoles} />
      {graphDemo && <footer className="workspace-statusbar" aria-label="Строка состояния">
        <div className="statusbar-left">
          <span className="statusbar-item">
            {graphStats
              ? `${graphStats.nodes} ${plural(graphStats.nodes, 'модуль', 'модуля', 'модулей')} · ${graphStats.edges} ${plural(graphStats.edges, 'связь', 'связи', 'связей')}`
              : `${view.snapshot.paths.length} ${plural(view.snapshot.paths.length, 'файл', 'файла', 'файлов')}`}
          </span>
          {graphStats && <>
            <span className="statusbar-sep" aria-hidden="true">·</span>
            <span className="statusbar-item statusbar-files">
              {`${view.snapshot.paths.length} ${plural(view.snapshot.paths.length, 'файл', 'файла', 'файлов')} всего`}
            </span>
          </>}
          {(graphSelectedPath || view.selected?.path) && <>
            <span className="statusbar-sep statusbar-file-sep" aria-hidden="true">·</span>
            <code className="statusbar-file" title={graphSelectedPath || view.selected.path}>{graphSelectedPath || view.selected.path}</code>
          </>}
        </div>
        <div className="statusbar-right">
          {view.urls?.llm && (
            <span className="statusbar-conn" data-ready={activeProvider ? String(activeProvider.ready) : undefined}
              title={activeProvider ? `${activeProvider.title}: ${activeProvider.detail}` : 'Проверяем доступность модели'}>
              <i className="model-dot" data-ready={activeProvider ? String(activeProvider.ready) : undefined} aria-hidden="true" />
              <span>{connText}</span>
            </span>
          )}
        </div>
      </footer>}
    </>}
  </main>;
}

const boot = JSON.parse(document.getElementById('workspace-data').textContent);
createRoot(document.getElementById('workspace-root')).render(<App initial={boot} />);
