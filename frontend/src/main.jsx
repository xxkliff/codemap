import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { requestJson, withQuery } from './api.js';
import { Header } from './catalog.jsx';
import { AssistantPanel, panelTabNames } from './panel.jsx';
import { Workbench } from './workbench.jsx';
import { loadHistory, rememberRepository } from './history.js';
import { ASK_EVENT } from './ask.js';
import { REVEAL_EVENT } from '../../codemap/static/inspector-place.mjs';
import { mountSplitter } from '../../codemap/static/splitter.mjs';

const VIEWS = ['overview', 'route', 'graph', 'flow'];
const narrowViewport = matchMedia('(max-width: 60rem)');

function savedPanelTab(snapshotKey) {
  try {
    const tab = localStorage.getItem(`codemap.panel-tab:${snapshotKey}`);
    if (panelTabNames.includes(tab)) return tab;
  } catch {
    // The active tab can still be selected without storage.
  }
  return 'inspector';
}

function currentCenter() {
  const query = new URLSearchParams(location.search);
  const mode = query.get('view');
  if (VIEWS.includes(mode)) return mode;
  return query.get('file') || mode ? 'code' : 'overview';
}

function useImportGraph(snapshot, url, active) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const current = result?.snapshot === snapshot && result.attempt === attempt ? result : null;

  useEffect(() => {
    if (!snapshot || !active || current) return;
    const controller = new AbortController();
    requestJson(withQuery(url, snapshot), { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setResult({ snapshot, attempt, data });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ snapshot, attempt, error: error.message });
      });
    return () => controller.abort();
  }, [snapshot, url, active, current, attempt]);

  return { data: current?.data, error: current?.error, loading: active && !current, retry: () => setAttempt((value) => value + 1) };
}

function App({ initial }) {
  const [view, setView] = useState(initial);
  const [narrow, setNarrow] = useState(narrowViewport.matches);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [panelSelection, setPanelSelection] = useState(null);
  const [selectedEdge, setSelectedEdge] = useState(null);
  const [center, setCenter] = useState(currentCenter);
  const [mobileView, setMobileView] = useState(initial.mobileView);
  const [error, setError] = useState('');
  const [recent, setRecent] = useState(loadHistory);
  const [pendingImport, setPendingImport] = useState(false);
  const snapshot = useMemo(() => view.snapshot && ({ repository: view.snapshot.repository, sha: view.snapshot.sha }),
    [view.snapshot?.repository, view.snapshot?.sha]);
  const snapshotKey = snapshot ? `${snapshot.repository}@${snapshot.sha}` : '';
  const restoredTab = useMemo(() => savedPanelTab(snapshotKey), [snapshotKey]);
  const activeTab = panelSelection?.snapshotKey === snapshotKey ? panelSelection.tab : restoredTab;
  const panelOpen = narrow ? mobilePanelOpen : !rightCollapsed;
  const graph = useImportGraph(snapshot, view.urls.graph, center === 'graph' || center === 'overview'
    || (panelOpen && activeTab === 'inspector' && /\.py$/i.test(view.selected?.path ?? '')));
  const panelTrigger = useRef(null);
  const panel = useRef(null);
  const resize = useRef(null);
  const splitter = useRef(null);
  const leftResize = useRef(null);
  const leftSplitter = useRef(null);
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
  useLayoutEffect(() => {
    const handle = resize.current;
    const workspace = handle?.closest('.workspace');
    if (!handle || !workspace || !leftResize.current) return;
    const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize);
    function mount(divider, { property, min, max, fraction, defaultWidth, onChange, ...options }) {
      workspace.style.removeProperty(property);
      onChange(false);
      return mountSplitter(divider, {
        ...options,
        minimum: () => Math.round(min * rem()),
        maximum: () => Math.floor(Math.min(max * rem(), innerWidth * fraction)),
        current: () => Math.round(divider.parentElement.getBoundingClientRect().width),
        fallback: () => Math.round(defaultWidth * rem()),
        apply: (size) => {
          if (size === null) workspace.style.removeProperty(property);
          else workspace.style.setProperty(property, `${size}px`);
        },
        onChange,
        // Preserve the drawing size during the drag and let ResizeObserver update it on release.
        onDragStart: () => {
          const { width, height } = workspace.querySelector('.graph-canvas')?.getBoundingClientRect() ?? {};
          if (width && height) {
            workspace.style.setProperty('--graph-drag-width', `${width}px`);
            workspace.style.setProperty('--graph-drag-height', `${height}px`);
          }
        },
        onDragEnd: () => {
          workspace.style.removeProperty('--graph-drag-width');
          workspace.style.removeProperty('--graph-drag-height');
        },
      });
    }
    splitter.current = mount(handle, {
      sign: -1, label: 'Ширина правой панели', storageKey: 'codemap.panel-width', property: '--question-width',
      min: 19, max: 38, fraction: .45, defaultWidth: 24, onChange: setRightCollapsed,
    });
    leftSplitter.current = mount(leftResize.current, {
      sign: 1, label: 'Ширина списка файлов', storageKey: 'codemap.tree-width', property: '--tree-width',
      min: 10, max: 40, fraction: .30, defaultWidth: 15, onChange: setLeftCollapsed,
    });
    return () => {
      splitter.current.destroy();
      leftSplitter.current.destroy();
      splitter.current = leftSplitter.current = null;
    };
  }, [snapshotKey]);

  // The inspector sits in the right panel: show it when a file or an arrow is selected (not over the graph on a phone).
  useEffect(() => {
    function reveal() {
      if (narrowViewport.matches) return;
      setActiveTab('inspector');
      splitter.current?.expand();
    }
    window.addEventListener(REVEAL_EVENT, reveal);
    return () => window.removeEventListener(REVEAL_EVENT, reveal);
  }, [snapshotKey]);

  // A question suggested on the overview opens the assistant with the text in its field.
  useEffect(() => {
    function ask() {
      setActiveTab('questions');
      if (narrowViewport.matches) setMobilePanelOpen(true);
      else splitter.current?.expand();
      requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById('code-question')?.focus({ preventScroll: true })));
    }
    window.addEventListener(ASK_EVENT, ask);
    return () => window.removeEventListener(ASK_EVENT, ask);
  }, [snapshotKey]);

  useEffect(() => {
    if (snapshot) setRecent(rememberRepository(snapshot.repository));
  }, [snapshot?.repository]);

  useEffect(() => {
    document.title = snapshot ? `${snapshot.repository} — CodeMap` : 'CodeMap';
  }, [snapshotKey]);

  useLayoutEffect(() => {
    if (focusSource.current) {
      focusSource.current = false;
      const target = source.current ?? document.querySelector('.file-view .github-link');
      target?.focus({ preventScroll: true });
    }
  }, [view.selected, center, mobileView, panelOpen]);

  function showPanel(tab, restoreFocus = false) {
    if (disclosure.current) disclosure.current.open = false;
    setActiveTab(tab);
    if (narrowViewport.matches) setMobilePanelOpen(true);
    else splitter.current?.expand();
    requestAnimationFrame(() => {
      const recent = sourceReturn.current;
      sourceReturn.current = null;
      const targets = { inspector: '#inspector-tab', questions: '#code-question', map: '#map-tab', search: '#code-search' };
      if (restoreFocus && recent?.isConnected && recent.getClientRects().length) recent.focus({ preventScroll: true });
      else panel.current?.querySelector(targets[tab])?.focus({ preventScroll: true });
    });
  }

  function setActiveTab(tab) {
    setPanelSelection({ snapshotKey, tab });
    try { localStorage.setItem(`codemap.panel-tab:${snapshotKey}`, tab); }
    catch { /* Keep the selection in this tab. */ }
  }

  function openPanel() { showPanel(activeTab, true); }

  function closePanel() {
    sourceReturn.current = null;
    if (narrowViewport.matches) setMobilePanelOpen(false);
    else splitter.current?.collapse();
    panelTrigger.current?.focus({ preventScroll: true });
  }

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
    setCenter('code');
    setMobileView('tree');
    history.pushState(null, '', routeFor({ view: 'tree' }));
    focusTree();
  }

  function focusTree() {
    requestAnimationFrame(() => {
      const tree = document.getElementById('file-browser');
      const selected = tree?.querySelector('.tree-link[aria-current="page"]');
      (selected?.getClientRects().length ? selected : tree?.querySelector('#tree-search'))?.focus();
    });
  }

  function openTree() {
    if (matchMedia('(max-width: 46rem)').matches) showTree();
    else {
      leftSplitter.current?.expand();
      focusTree();
    }
  }

  function closeTree() {
    leftSplitter.current?.collapse();
    requestAnimationFrame(() => document.querySelector('.tree-open')?.focus({ preventScroll: true }));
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
      setSelectedEdge(null);
      setCenter('code');
      setMobileView('file');
      focusSource.current = true;
      if (narrowViewport.matches && panelOpen) {
        sourceReturn.current = link;
        setMobilePanelOpen(false);
      }
    } catch (error) { if (error.name !== 'AbortError') setError(error.message); }
  }

  async function selectFile(path, fromTree = false) {
    setSelectedEdge(null);
    if (fromTree && center !== 'graph') return openFile(routeFor({ file: path }));
    if (path === view.selected?.path && !view.selected.range) {
      navigation.current?.abort();
      return;
    }
    setError('');
    try {
      const target = routeFor({ file: path });
      const data = await readPage(target);
      if (!data) return;
      const mode = currentCenter();
      if (mode !== 'code') target.searchParams.set('view', mode);
      history.pushState(null, '', target);
      setView(data);
      setMobileView('file');
    } catch (error) { if (error.name !== 'AbortError') setError(error.message); }
  }

  function openInspectedFile(path, { startLine, endLine, trigger } = {}) {
    return openFile(routeFor({ file: path, start_line: startLine, end_line: endLine }), trigger);
  }

  function inspectEdge(edge) {
    setSelectedEdge(edge);
    if (edge) showPanel('inspector');
  }

  useEffect(() => {
    async function back() {
      setError('');
      try {
        const data = await readPage(location.href);
        if (!data) return;
        setView(data);
        setSelectedEdge(null);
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
    setSelectedEdge(null);
    setCenter('code');
    setError('');
    setMobilePanelOpen(false);
    sourceReturn.current = null;
  }

  return <main className={`workspace${snapshot ? '' : ' workspace-empty'}`} data-mobile-view={mobileView} data-center-view={center}>
    <Header {...{ view, openSnapshot, panelOpen, openPanel, panelTrigger, disclosure }} pending={pendingImport} recent={recent} setRecent={setRecent}
      setPending={setPendingImport} onCatalog={(data) => setView((current) => ({ ...current, catalog: data.catalog }))} />
    {snapshot && <>
      <Workbench key={`workbench:${snapshotKey}`} {...{ view, snapshot, center, selectCenter, openFile, showTree, source, error,
        graph, selectFile, inspectEdge, selectedEdge, leftResize, openTree, closeTree, mobileView }} leftOpen={!leftCollapsed} />
      <AssistantPanel key={`panel:${snapshotKey}`} {...{ snapshot, snapshotKey, activeTab, setActiveTab, panel, resize, narrow,
        graph, selectFile, selectedEdge }} selected={view.selected?.path} urls={view.urls} open={panelOpen} close={closePanel}
        openSource={openFile} openInspectedFile={openInspectedFile} selectEdge={setSelectedEdge} clearEdge={() => setSelectedEdge(null)} />
    </>}
  </main>;
}

const boot = JSON.parse(document.getElementById('workspace-data').textContent);
createRoot(document.getElementById('workspace-root')).render(<App initial={boot} />);
