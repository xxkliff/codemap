import { useLayoutEffect, useMemo, useState } from 'react';
import { tabArrow } from './api.js';
import { Fragments, Icon } from './icons.jsx';
import { isMarkdown, markdownAnchor, MarkdownPreview } from './markdown.jsx';
import { ExecutionFlow } from './flow.jsx';
import { ImportGraph } from './graph-pane.jsx';
import { FileTreePane } from './file-tree.jsx';
import { Overview } from './overview.jsx';
import { ProjectRoute } from './route.jsx';
import { roleMap } from './repo-map.js';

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

const centerModes = ['overview', 'route', 'code', 'graph', 'flow'];
const centerLabels = { overview: 'Обзор', route: 'Маршрут', code: 'Код', graph: 'Граф', flow: 'Выполнение' };
const centerNames = { overview: 'Обзор проекта', route: 'Маршрут по проекту', graph: 'Граф импортов', flow: 'Ход выполнения' };

export function Workbench({ view, snapshot, center, selectCenter, selectFile, openFile, showTree, source, error,
  graph, selectedEdge, inspectEdge, leftOpen, leftResize, openTree, closeTree, mobileView }) {
  const selectedPath = view.selected?.path;
  const roles = useMemo(() => roleMap(graph.data), [graph.data]);
  return <div className="workbench">
    <FileTreePane {...{ view, snapshot, selectedPath, selectFile, closeTree, leftResize, leftOpen, center, mobileView }} />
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
      <Overview active={center === 'overview'} {...{ snapshot, urls: view.urls, graph: graph.data, roles, selectCenter, openFile }}
        paths={view.snapshot.paths} />
      <ProjectRoute active={center === 'route'} {...{ snapshot, urls: view.urls, openFile, selectCenter }} />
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
