import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { followLink, tabArrow, withQuery } from './api.js';
import { Fragments, Icon } from './icons.jsx';
import { isMarkdown, markdownAnchor, MarkdownPreview } from './markdown.jsx';
import { ExecutionFlow } from './flow.jsx';

function FileTree({ directory, snapshot, index, selected, selectFile, depth = 0, prefix = '' }) {
  return <ul className="tree" style={{ '--depth': depth }} role="list">
    {Object.entries(directory.folders).map(([name, child]) => {
      const branch = `${prefix}${name}/`;
      return <li key={branch}><Folder name={name} selectedPath={selected?.startsWith(branch) ? selected : null}
        expanded={depth === 0 && name === 'src'}>
        <FileTree directory={child} {...{ snapshot, index, selected, selectFile }} depth={depth + 1} prefix={branch} />
      </Folder></li>;
    })}
    {directory.files.map(([name, path]) => <li key={path}>
      <a className="tree-row tree-link" href={withQuery(index, { ...snapshot, file: path }).href} title={path}
        aria-current={selected === path ? 'page' : undefined} onClick={(event) => followLink(event, () => selectFile(path, true))}>
        <Icon name="file" className="entry-icon" /><span className="row-name">{name}</span>
      </a>
    </li>)}
  </ul>;
}

function Folder({ name, selectedPath, expanded, children }) {
  const details = useRef(null);
  useLayoutEffect(() => { if (selectedPath) details.current.open = true; }, [selectedPath]);
  return <details ref={details} open={expanded || selectedPath ? true : undefined}>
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

const graphDepths = [
  { value: '1', label: '1', title: '1 уровень связей' },
  { value: '2', label: '2', title: '2 уровня связей' },
  { value: '3', label: '3', title: '3 уровня связей' },
  { value: 'all', label: 'Полный граф', title: 'Все файлы и связи' },
];

function ImportGraph({ active, resource, moduleUrl, selectedPath, selectedEdge, selectFile, inspectEdge, openFile }) {
  const { data, loading, error, retry } = resource;
  const [renderer, setRenderer] = useState(null);
  const [moduleError, setModuleError] = useState('');
  const [moduleAttempt, setModuleAttempt] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const graph = useRef(null);
  const controller = useRef(null);
  const help = useRef(null);
  const selection = useRef(null);
  selection.current = { selectedPath, selectedEdge, selectFile, inspectEdge, openFile };
  const hasNodes = Boolean(data?.nodes.length);

  useEffect(() => {
    if (!active || !hasNodes || renderer || moduleError) return;
    let canceled = false;
    const url = new URL(moduleUrl, location.href);
    if (moduleAttempt) url.searchParams.set('retry', moduleAttempt);
    import(url.href)
      .then(({ renderImportGraph }) => { if (!canceled) setRenderer(() => renderImportGraph); })
      .catch(() => { if (!canceled) setModuleError('Не удалось загрузить граф.'); });
    return () => { canceled = true; };
  }, [active, hasNodes, moduleUrl, renderer, moduleError, moduleAttempt]);

  useEffect(() => {
    if (!helpOpen) return;
    const outside = (event) => { if (!help.current?.contains(event.target)) setHelpOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [helpOpen]);

  useEffect(() => {
    if (!renderer || !data?.nodes.length) return;
    const instance = renderer(graph.current, data, {
      selectedPath: selection.current.selectedPath,
      onSelect: (path) => selection.current.selectFile(path),
      onEdgeSelect: (edge) => selection.current.inspectEdge(edge),
      openFile: (url) => selection.current.openFile(url),
    });
    controller.current = instance;
    if (selection.current.selectedEdge) instance.setEdge(selection.current.selectedEdge);
    return () => { instance.destroy(); controller.current = null; };
  }, [data, renderer]);

  useEffect(() => { controller.current?.setSelected(selectedPath); }, [selectedPath]);
  useEffect(() => { controller.current?.setEdge(selectedEdge); }, [selectedEdge]);
  useEffect(() => { if (active) controller.current?.resize(); }, [active]);

  const pending = loading || (hasNodes && !renderer && !moduleError);
  const failure = error || moduleError;
  const ready = hasNodes && Boolean(renderer);
  function retryGraph() {
    if (error) retry();
    else {
      setModuleError('');
      setModuleAttempt((attempt) => attempt + 1);
    }
  }

  return <div ref={graph} id="graph-content" className="graph-view center-graph" role="tabpanel"
    aria-labelledby="graph-mode-tab" hidden={!active} tabIndex={0}>
    <form className="graph-controls" hidden={!ready}>
      <div className="graph-depth" role="group" aria-label="Глубина связей">
        <span className="graph-depth-label">Связи</span>
        {graphDepths.map(({ value, label, title }) => <button className="command" type="button" key={value}
          data-graph-depth={value} aria-pressed={value === '1'} aria-label={value === 'all' ? undefined : title}
          title={title}>{label}</button>)}
      </div>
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
      <div className="graph-help" ref={help} onKeyDown={(event) => {
        if (event.key === 'Escape' && helpOpen) { event.stopPropagation(); setHelpOpen(false); event.currentTarget.querySelector('button').focus(); }
      }}>
        <button className="command graph-help-button" type="button" aria-label="Справка" title="Справка" aria-expanded={helpOpen} aria-controls="graph-help-panel"
          onClick={() => setHelpOpen(!helpOpen)}><Icon name="help" /><span>Справка</span></button>
        <div id="graph-help-panel" className="graph-help-panel" hidden={!helpOpen}>
          <p>{data?.edges.length ? 'Стрелки ведут к импортируемым файлам. Размер узла показывает его связанность по PageRank.' : 'В снимке нет внутренних импортов.'}</p>
          <p>Выберите файл, чтобы увидеть его связи. Выберите стрелку, чтобы открыть соответствующий импорт в инспекторе.</p>
          <div className="graph-key-slot" />
        </div>
      </div>
    </form>
    <div className="graph-feedback">
      <p className="loading graph-status" role="status">{pending ? 'Загружаем граф…' : data && !hasNodes ? 'В снимке нет Python-файлов.' : ''}</p>
      {failure && <><p className="error graph-error" role="alert">{failure}</p>
        <button className="command graph-retry" type="button" onClick={retryGraph}>Повторить</button></>}
      <p className="graph-scope-summary" role="status" />
      <p className="sr-only graph-selection-status" role="status" />
    </div>
    <div className="graph-frame">
      <div className="graph-canvas" aria-hidden="true" />
      <div className="graph-zoom" role="group" aria-label="Масштаб графа" hidden={!ready}>
        <button className="command graph-zoom-out" type="button" aria-label="Уменьшить"><Icon name="minus" /></button>
        <button className="command graph-zoom-in" type="button" aria-label="Увеличить"><Icon name="plus" /></button>
        <button className="command graph-fit" type="button">Уместить</button>
      </div>
    </div>
  </div>;
}

const centerModes = ['code', 'graph', 'flow'];
const centerLabels = { code: 'Код', graph: 'Граф', flow: 'Выполнение' };
const centerNames = { graph: 'Граф импортов', flow: 'Ход выполнения' };

export function Workbench({ view, snapshot, center, selectCenter, selectFile, openFile, showTree, source, error,
  graph, selectedEdge, inspectEdge, leftOpen, leftResize, openTree, closeTree, mobileView }) {
  const selectedPath = view.selected?.path;
  const tree = useRef(null);
  useLayoutEffect(() => {
    const selected = tree.current?.querySelector('.tree-link[aria-current="page"]');
    if (selected?.getClientRects().length) selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedPath, center, leftOpen, mobileView]);

  return <div className="workbench">
    <nav ref={tree} id="file-browser" className="file-browser" aria-labelledby="files-title">
      <div ref={leftResize} className="tree-resize" />
      <div className="pane-heading tree-heading">
        <h2 id="files-title">Файлы</h2><span className="file-count" title="Всего файлов">{view.snapshot.paths.length}</span>
        <button className="command tree-close" type="button" onClick={closeTree} aria-controls="file-browser"
          aria-label="Скрыть дерево файлов" title="Скрыть дерево файлов"><Icon name="chevron" className="back-chevron" /></button>
      </div>
      <div className="tree-scroll"><FileTree directory={view.tree} snapshot={snapshot} index={view.urls.index}
        selected={selectedPath} selectFile={selectFile} /></div>
    </nav>
    <div className="center-view">
      <header className="pane-heading center-view-bar">
        <button className="command tree-open" type="button" onClick={openTree} aria-controls="file-browser"
          aria-label="Файлы" title="Показать дерево файлов">
          <Icon name="panel" className="tree-panel-icon" /><span>Файлы</span>
        </button>
        <div className="center-view-tabs" role="tablist" aria-label="Режим просмотра исходников"
          onKeyDown={(event) => tabArrow(event, centerModes, center, selectCenter)}>
          {centerModes.map((mode) => <button className="command center-view-tab" id={`${mode}-mode-tab`} key={mode} type="button" role="tab"
            aria-controls={`${mode}-content`} aria-label={centerNames[mode]} aria-selected={center === mode} tabIndex={center === mode ? 0 : -1}
            onClick={() => selectCenter(mode)}>{centerLabels[mode]}</button>)}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </header>
      <div id="code-content" role="tabpanel" aria-labelledby="code-mode-tab" className="center-code" hidden={center !== 'code'}>
        <FileView active={center === 'code'} selected={view.selected} paths={view.snapshot.paths} index={view.urls.index}
          {...{ snapshot, openFile, showTree, source }} />
      </div>
      <ImportGraph active={center === 'graph'} resource={graph} moduleUrl={view.urls.graphModule}
        {...{ selectedPath, selectedEdge, selectFile, inspectEdge, openFile }} />
      <ExecutionFlow active={center === 'flow'} {...{ snapshot, urls: view.urls, openFile }} />
    </div>
  </div>;
}
