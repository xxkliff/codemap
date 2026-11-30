import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { followLink, requestJson, tabArrow, withQuery } from './api.js';
import { Fragments, Icon } from './icons.jsx';
import { isMarkdown, markdownAnchor, MarkdownPreview } from './markdown.jsx';
import { mountSplitter } from '../../codemap/static/splitter.mjs';
import { ExecutionFlow } from './flow.jsx';

function FileTree({ directory, snapshot, index, selected, openFile, depth = 0, prefix = '' }) {
  return <ul className="tree" style={{ '--depth': depth }} role="list">
    {Object.entries(directory.folders).map(([name, child]) => {
      const branch = `${prefix}${name}/`;
      return <li key={branch}><Folder name={name} active={selected?.startsWith(branch)} expanded={depth === 0 && name === 'src'}>
        <FileTree directory={child} {...{ snapshot, index, selected, openFile }} depth={depth + 1} prefix={branch} />
      </Folder></li>;
    })}
    {directory.files.map(([name, path]) => <li key={path}>
      <a className="tree-row tree-link" href={withQuery(index, { ...snapshot, file: path }).href} title={path}
        aria-current={selected === path ? 'page' : undefined} onClick={(event) => followLink(event, openFile)}>
        <Icon name="file" className="entry-icon" /><span className="row-name">{name}</span>
      </a>
    </li>)}
  </ul>;
}

function Folder({ name, active, expanded, children }) {
  const details = useRef(null);
  useEffect(() => { if (active) details.current.open = true; }, [active]);
  return <details ref={details} open={expanded || active ? true : undefined}>
    <summary className="tree-row"><Icon name="chevron" className="tree-chevron" /><Icon name="folder" className="entry-icon" />
      <span className="row-name" title={name}>{name}</span></summary>
    {children}
  </details>;
}

function FileView({ active, selected, paths, snapshot, index, openFile, showTree, source }) {
  const [format, setFormat] = useState(null);
  const [start, end] = selected?.range ?? [];
  const markdown = selected && isMarkdown(selected.path);
  const preview = markdown && (format?.file === selected ? format.preview : !start);
  const { files, directories } = useMemo(() => {
    const directories = new Set();
    for (const path of paths) {
      for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
        directories.add(path.slice(0, slash));
      }
    }
    return { files: new Set(paths), directories };
  }, [paths]);

  useLayoutEffect(() => {
    if (!preview || !source.current) return;
    source.current.scrollTo(0, 0);
    if (!start) markdownAnchor(source.current, location.hash)?.scrollIntoView({ block: 'start', inline: 'nearest' });
  }, [preview, selected, source, start]);

  useLayoutEffect(() => {
    if (!active || preview || !start) return;
    const range = source.current?.querySelector('.source-range');
    if (range) source.current.scrollTop = range.offsetTop;
  }, [active, preview, selected, source, start]);

  if (!selected) return <p className="source-empty">В снимке нет файлов.</p>;
  return <section className="file-view" aria-labelledby="file-title">
    <header className="pane-heading file-heading">
      <button className="command back-to-tree" type="button" onClick={showTree}>
        <Icon name="chevron" className="back-chevron" /><span>К дереву</span>
      </button>
      <div className="file-location" title={selected.path}><Icon name="file" /><h2 id="file-title"><code>{selected.path}</code></h2></div>
      <a className="command github-link" href={selected.github_url} target="_blank" rel="noopener noreferrer" aria-label="Открыть на GitHub">
        <span className="github-label">GitHub</span><Icon name="external" />
      </a>
      {markdown && <div className="markdown-modes" role="group" aria-label="Режим Markdown">
        <button className="command" type="button" aria-pressed={preview}
          onClick={() => setFormat({ file: selected, preview: true })}>Просмотр</button>
        <button className="command" type="button" aria-pressed={!preview}
          onClick={() => setFormat({ file: selected, preview: false })}>Исходник</button>
      </div>}
    </header>
    {selected.numbers ? <div ref={source} className="source-scroll" tabIndex={0} role="region"
      aria-label={preview ? 'Просмотр Markdown' : start ? `Содержимое файла, выделены строки ${start}–${end}` : 'Содержимое файла'}>
      {preview
        ? <MarkdownPreview text={selected.fragments[0][1]} path={selected.path} {...{ snapshot, files, directories, index, openFile }} />
        : <div className="source-contents" style={start ? { '--range-offset': start - 1, '--range-length': end - start + 1 } : undefined}>
          {start && <span id="cited-lines" className="source-range" aria-hidden="true" />}
          <pre className="source-gutter" aria-hidden="true">{selected.numbers}</pre>
          <pre className="source-code"><code><Fragments parts={selected.fragments} /></code></pre>
        </div>}
    </div> : <p className="source-empty">Файл пуст.</p>}
  </section>;
}

function ImportGraph({ active, snapshot, urls, openFile }) {
  const [payload, setPayload] = useState(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const graph = useRef(null);
  const help = useRef(null);
  const navigation = useRef(openFile);
  navigation.current = openFile;
  const mounted = useRef(true);
  const started = useRef(false);
  const request = useRef(null);

  useEffect(() => () => { mounted.current = false; request.current?.abort(); }, []);
  useEffect(() => {
    if (!active || started.current) return;
    started.current = true;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError('');
    Promise.all([requestJson(withQuery(urls.graph, snapshot), { signal: controller.signal }), import(urls.graphModule)])
      .then(([{ data }, module]) => { if (mounted.current) setPayload({ data, module }); })
      .catch((error) => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setPending(false); });
  }, [active, attempt]);

  useEffect(() => {
    if (!helpOpen) return;
    const outside = (event) => { if (!help.current?.contains(event.target)) setHelpOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [helpOpen]);

  useEffect(() => {
    if (!payload?.data.nodes.length) return;
    return payload.module.renderImportGraph(graph.current, payload.data, (url) => navigation.current(url));
  }, [payload]);

  return <div ref={graph} id="graph-content" className="graph-view center-graph" role="tabpanel"
    aria-labelledby="graph-mode-tab" hidden={!active} tabIndex={0}>
    <form className="graph-controls" hidden={!payload?.data.nodes.length}>
      <label className="sr-only" htmlFor="graph-query">Найти модуль</label>
      <input id="graph-query" name="graph-query" type="search" placeholder="Найти файл…" autoComplete="off" />
      <label className="sr-only" htmlFor="graph-layout">Раскладка</label>
      <select id="graph-layout" name="layout" defaultValue="layers" title="Как расположить файлы">
        <option value="layers">По слоям</option><option value="cose">Свободная</option></select>
      <button className="command graph-order" type="button" aria-pressed="true" title="Номера показывают, в каком порядке удобно читать файлы">Порядок чтения</button>
      <details className="graph-more">
        <summary className="command">Список файлов</summary>
        <div className="graph-more-panel">
          <label htmlFor="graph-file">Модуль</label><select id="graph-file" name="file" />
          <button className="command" type="submit">Открыть файл</button>
        </div>
      </details>
      <div className="graph-zoom" role="group" aria-label="Масштаб графа">
        <button className="command graph-zoom-out" type="button" aria-label="Уменьшить"><Icon name="minus" /></button>
        <button className="command graph-zoom-in" type="button" aria-label="Увеличить"><Icon name="plus" /></button>
        <button className="command graph-fit" type="button">Уместить</button>
      </div>
      <div className="graph-help" ref={help} onKeyDown={(event) => {
        if (event.key === 'Escape' && helpOpen) { event.stopPropagation(); setHelpOpen(false); event.currentTarget.querySelector('button').focus(); }
      }}>
        <button className="command graph-help-button" type="button" aria-expanded={helpOpen} aria-controls="graph-help-panel"
          onClick={() => setHelpOpen(!helpOpen)}><Icon name="help" /><span>Справка</span></button>
        <div id="graph-help-panel" className="graph-help-panel" hidden={!helpOpen}>
          <p>{payload?.data.edges.length ? 'Стрелки ведут к импортируемым файлам. Размер узла показывает его связанность по PageRank.' : 'В снимке нет внутренних импортов.'}</p>
          <p>Нажмите на файл, чтобы увидеть, с чем он связан. Нажмите на стрелку — покажем код, которым два файла соединены.</p>
          <div className="graph-key-slot" />
        </div>
      </div>
    </form>
    <div className="graph-feedback">
      <p className="loading graph-status" role="status">{pending ? 'Загружаем граф…' : payload && !payload.data.nodes.length ? 'В снимке нет Python-файлов.' : ''}</p>
      {error && <><p className="error graph-error" role="alert">{error}</p>
        <button className="command graph-retry" type="button" onClick={() => { started.current = false; setAttempt(attempt + 1); }}>Повторить</button></>}
      <p className="sr-only graph-selection-status" role="status" />
    </div>
    <div className="graph-frame" aria-hidden="true"><div className="graph-canvas" /></div>
  </div>;
}

const centerModes = ['code', 'graph', 'flow'];
const centerLabels = { code: 'Код', graph: 'Граф импортов', flow: 'Ход выполнения' };

export function Workbench({ view, snapshot, center, selectCenter, openFile, showTree, source, error }) {
  const tree = useRef(null);
  useLayoutEffect(() => {
    const selected = tree.current?.querySelector('.tree-link[aria-current="page"]');
    if (selected?.getClientRects().length) selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [view.selected, center]);

  const handle = useRef(null);
  useEffect(() => {
    const nav = tree.current;
    const workspace = nav?.closest('.workspace');
    if (!handle.current || !workspace) return;
    const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize);
    const splitter = mountSplitter(handle.current, {
      axis: 'x', sign: 1, label: 'Ширина списка файлов', storageKey: 'codemap.tree-width',
      minimum: () => Math.round(10 * rem()),
      maximum: () => Math.floor(Math.min(40 * rem(), innerWidth * .5)),
      current: () => Math.round(nav.getBoundingClientRect().width),
      fallback: () => Math.round(15 * rem()),
      strip: 14,
      apply: (size) => (size === null ? workspace.style.removeProperty('--tree-width') : workspace.style.setProperty('--tree-width', `${size}px`)),
      // The graph keeps its drawing size while the frame changes, otherwise it is cleared on every frame.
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
    return () => splitter.destroy();
  }, []);

  return <div className="workbench">
    <nav ref={tree} className="file-browser" aria-labelledby="files-title">
      <div ref={handle} className="tree-resize" />
      <div className="pane-heading tree-heading"><h2 id="files-title">Файлы</h2><span className="file-count" title="Всего файлов">{view.snapshot.paths.length}</span></div>
      <div className="tree-scroll"><FileTree directory={view.tree} snapshot={snapshot} index={view.urls.index}
        selected={view.selected?.path} openFile={openFile} /></div>
    </nav>
    <div className="center-view">
      <header className="pane-heading center-view-bar">
        <div className="center-view-tabs" role="tablist" aria-label="Режим просмотра исходников"
          onKeyDown={(event) => tabArrow(event, centerModes, center, selectCenter)}>
          {centerModes.map((mode) => <button className="command center-view-tab" id={`${mode}-mode-tab`} key={mode} type="button" role="tab"
            aria-controls={`${mode}-content`} aria-selected={center === mode} tabIndex={center === mode ? 0 : -1}
            onClick={() => selectCenter(mode)}>{centerLabels[mode]}</button>)}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </header>
      <div id="code-content" role="tabpanel" aria-labelledby="code-mode-tab" className="center-code" hidden={center !== 'code'}>
        <FileView active={center === 'code'} selected={view.selected} paths={view.snapshot.paths} index={view.urls.index}
          {...{ snapshot, openFile, showTree, source }} />
      </div>
      <ImportGraph active={center === 'graph'} {...{ snapshot, urls: view.urls, openFile }} />
      <ExecutionFlow active={center === 'flow'} {...{ snapshot, urls: view.urls, openFile }} />
    </div>
  </div>;
}
