import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { followLink, requestJson, tabArrow, withQuery } from './api.js';
import { Fragments, Icon, InspectorIcon } from './icons.jsx';
import { isMarkdown, markdownAnchor, MarkdownPreview } from './markdown.jsx';
import { mountSplitter } from '../../codemap/static/splitter.mjs';
import { ExecutionFlow } from './flow.jsx';
import { Overview } from './overview.jsx';
import { ProjectRoute } from './route.jsx';
import { roleMap } from './repo-map.js';
import { getPlace, subscribePlace, togglePlace } from '../../codemap/static/inspector-place.mjs';
import { ROLES } from '../../codemap/static/dependency-layers.mjs';

function FileTree({ directory, snapshot, index, selected, openFile, roles, depth = 0, prefix = '' }) {
  return <ul className="tree" style={{ '--depth': depth }} role="list">
    {Object.entries(directory.folders).map(([name, child]) => {
      const branch = `${prefix}${name}/`;
      return <li key={branch}><Folder name={name} active={selected?.startsWith(branch)} expanded={depth === 0 && name === 'src'}>
        <FileTree directory={child} {...{ snapshot, index, selected, openFile, roles }} depth={depth + 1} prefix={branch} />
      </Folder></li>;
    })}
    {directory.files.map(([name, path]) => <li key={path}>
      <a className="tree-row tree-link" href={withQuery(index, { ...snapshot, file: path }).href} title={path}
        aria-current={selected === path ? 'page' : undefined} onClick={(event) => followLink(event, openFile)}>
        {roles.get(path)
          ? <i className={`entry-icon role-dot role-${roles.get(path)}`} aria-hidden="true" />
          : <Icon name="file" className="entry-icon" />}
        <span className="row-name">{name}</span>
        {roles.get(path) && <span className="sr-only">, {ROLES[roles.get(path)].title}</span>}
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

  function scrollToRange() {
    const range = source.current?.querySelector('.source-range');
    if (range) source.current.scrollTop = Math.max(0, range.offsetTop - 44);
  }

  useLayoutEffect(() => {
    if (!active || preview || !start) return;
    scrollToRange();
  }, [active, preview, selected, source, start]);

  function renderGutter(numbers) {
    if (!start || !end) return numbers;
    const allLines = numbers.split('\n');
    const before = allLines.slice(0, start - 1);
    const inside = allLines.slice(start - 1, end);
    const after = allLines.slice(end);
    return <>
      {before.length > 0 && `${before.join('\n')}\n`}
      <span className="source-gutter-active">{inside.join('\n')}</span>
      {after.length > 0 && `\n${after.join('\n')}`}
    </>;
  }

  if (!selected) return <p className="source-empty">В снимке нет файлов.</p>;
  const rangeLabel = start ? (start === end ? `Строка ${start}` : `Строки ${start}–${end}`) : '';
  return <section className="file-view" aria-labelledby="file-title">
    <header className="pane-heading file-heading">
      <button className="command back-to-tree" type="button" onClick={showTree}>
        <Icon name="chevron" className="back-chevron" /><span>К дереву</span>
      </button>
      <div className="file-location" title={selected.path}><Icon name="file" /><h2 id="file-title"><code>{selected.path}</code></h2></div>
      {start && !preview && (
        <button className="command file-range-badge" type="button" onClick={scrollToRange}
          title="Показать выделенный фрагмент"
          aria-label={`Выделены строки ${start === end ? start : `${start}–${end}`}. Нажмите, чтобы прокрутить к фрагменту`}>
          <span className="file-range-dot" aria-hidden="true" />
          <span>{rangeLabel}</span>
        </button>
      )}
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
          {start && <span key={`${selected.path}:${start}-${end}`} id="cited-lines" className="source-range" aria-hidden="true" />}
          <pre className="source-gutter" aria-hidden="true">{renderGutter(selected.numbers)}</pre>
          <pre className="source-code"><code><Fragments parts={selected.fragments} /></code></pre>
        </div>}
    </div> : <p className="source-empty">Файл пуст.</p>}
  </section>;
}

function ImportGraph({ active, urls, graph, retryGraph, openFile }) {
  const [module, setModule] = useState(null);
  const [moduleError, setModuleError] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);
  const place = useSyncExternalStore(subscribePlace, getPlace);
  const view = useRef(null);
  const help = useRef(null);
  const navigation = useRef(openFile);
  navigation.current = openFile;

  useEffect(() => {
    if (!active || module || moduleError) return;
    import(urls.graphModule).then(setModule).catch((failure) => setModuleError(failure.message));
  }, [active, module, moduleError]);

  useEffect(() => {
    if (!helpOpen) return;
    const outside = (event) => { if (!help.current?.contains(event.target)) setHelpOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [helpOpen]);

  const data = graph.data;
  useEffect(() => {
    if (!module || !data?.nodes.length) return;
    return module.renderImportGraph(view.current, data, (url) => navigation.current(url));
  }, [module, data]);

  const error = graph.error || moduleError;
  const pending = graph.pending || (active && !module && !moduleError);
  return <div ref={view} id="graph-content" className="graph-view center-graph" role="tabpanel"
    aria-labelledby="graph-mode-tab" hidden={!active} tabIndex={0}>
    <form className="graph-controls" hidden={!data?.nodes.length}>
      <label className="sr-only" htmlFor="graph-query">Найти модуль</label>
      <input id="graph-query" name="graph-query" type="search" placeholder="Поиск…" autoComplete="off" />
      <div className="graph-layout" role="group" aria-label="Как показать файлы">
        <button className="command" type="button" data-layout="scheme" aria-pressed="true" title="Слои: сверху файлы, которые подключают другие, внизу — на что все опираются. Линии с прямыми углами, номера на углах блоков. Блоки можно двигать, линии перестроятся">Схема</button>
        <button className="command" type="button" data-layout="free" aria-pressed="false" title="Карта блоков: файлы собраны в логические части проекта (их определяет ИИ, без него — по папкам). Нажмите на блок, чтобы узнать о нём; нажмите дважды, чтобы раскрыть">Свободно</button>
      </div>
      <button className="command graph-blocks" type="button" title="Раскрыть или свернуть все блоки карты" hidden>Развернуть всё</button>
      <button className="command graph-order" type="button" aria-pressed="true" title="Номера показывают, в каком порядке удобно читать файлы: сверху вниз">Номера</button>      <details className="graph-more">
        <summary className="command" title="Выбрать файл из списка">Файлы</summary>
        <div className="graph-more-panel">
          <label htmlFor="graph-file">Модуль</label><select id="graph-file" name="file" />
          <button className="command" type="submit">Открыть файл</button>
        </div>
      </details>
      <div className="graph-zoom" role="group" aria-label="Масштаб графа">
        <button className="command graph-zoom-out" type="button" aria-label="Уменьшить"><Icon name="minus" /></button>
        <button className="command graph-zoom-in" type="button" aria-label="Увеличить"><Icon name="plus" /></button>
        <button className="command graph-fit" type="button">Уместить</button>
        <button className="command graph-reset" type="button" title="Вернуть блоки в исходное положение (только в этом режиме отображения)" aria-label="Вернуть блоки в исходное положение"><Icon name="reset" /></button>
      </div>
      <button className="command graph-inspector" type="button" onClick={togglePlace}
        title={place === 'right' ? 'Инспектор сейчас в правой панели. Нажмите, чтобы вернуть его вниз' : 'Инспектор сейчас под графом. Нажмите, чтобы перенести его в правую панель'}
        aria-label={`Инспектор: ${place === 'right' ? 'в правой панели' : 'снизу'}. ${place === 'right' ? 'Вернуть вниз' : 'Перенести в правую панель'}`}>
        <InspectorIcon place={place} />
      </button>
      <div className="graph-help" ref={help} onKeyDown={(event) => {
        if (event.key === 'Escape' && helpOpen) { event.stopPropagation(); setHelpOpen(false); event.currentTarget.querySelector('button').focus(); }
      }}>
        <button className="command graph-help-button" type="button" aria-expanded={helpOpen} aria-controls="graph-help-panel" title="Справка" aria-label="Справка"
          onClick={() => setHelpOpen(!helpOpen)}><Icon name="help" /><span>Справка</span></button>
        <div id="graph-help-panel" className="graph-help-panel" hidden={!helpOpen}>
          <p>{data?.edges.length ? 'Стрелки ведут к импортируемым файлам. Размер узла показывает его связанность по PageRank.' : 'В снимке нет внутренних импортов.'}</p>
          <p>Нажмите на файл, чтобы увидеть, с чем он связан. Нажмите на стрелку — покажем код, которым два файла соединены.</p>
          <p>В «Свободно» нажмите на блок, чтобы раскрыть его; кнопка «Свернуть» на рамке или двойной клик по ней сворачивают обратно. Толщина стрелки между блоками показывает число импортов. Пока блоки свёрнуты, видны только главные связи: остальные появляются при наведении на блок.</p>
          <p>Блоки можно двигать в любом режиме: у «Схемы» и «Свободно» своё расположение, и каждое запоминается. Названия блоков, роли файлов и группы в «Свободно» определяет ИИ по коду, а не по тому, сколько файлов импортируют модуль. Кнопка со стрелкой возвращает блоки текущего режима на исходные места.</p>
          <div className="graph-key-slot" />
        </div>
      </div>
    </form>
    <div className="graph-feedback">
      <p className="loading graph-status" role="status">{pending ? 'Загружаем граф…' : data && !data.nodes.length ? 'В снимке нет Python-файлов.' : ''}</p>
      {error && <><p className="error graph-error" role="alert">{error}</p>
        <button className="command graph-retry" type="button" onClick={() => { setModuleError(''); retryGraph(); }}>Повторить</button></>}
      <p className="sr-only graph-selection-status" role="status" />
    </div>
    <div className="graph-frame" aria-hidden="true"><div className="graph-canvas" /></div>
  </div>;
}

export const centerModes = ['overview', 'route', 'code', 'graph', 'flow'];
const centerLabels = { overview: 'Обзор', route: 'Маршрут', code: 'Код', graph: 'Граф', flow: 'Ход выполнения' };

export function Workbench({ view, snapshot, center, selectCenter, openFile, showTree, source, error }) {
  const tree = useRef(null);
  const [graph, setGraph] = useState({ data: null, error: '', pending: true });
  const [attempt, setAttempt] = useState(0);
  const roles = useMemo(() => roleMap(graph.data), [graph.data]);
  useEffect(() => {
    const controller = new AbortController();
    setGraph((current) => ({ ...current, error: '', pending: true }));
    requestJson(withQuery(view.urls.graph, snapshot), { signal: controller.signal })
      .then(({ data }) => setGraph({ data, error: '', pending: false }))
      .catch((failure) => { if (!controller.signal.aborted) setGraph({ data: null, error: failure.message, pending: false }); });
    return () => controller.abort();
  }, [attempt]);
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
    return () => splitter.destroy();
  }, []);

  return <div className="workbench">
    <nav ref={tree} className="file-browser" aria-labelledby="files-title">
      <div ref={handle} className="tree-resize" />
      <div className="pane-heading tree-heading"><h2 id="files-title">Файлы</h2><span className="file-count" title="Всего файлов">{view.snapshot.paths.length}</span></div>
      <div className="tree-scroll"><FileTree directory={view.tree} snapshot={snapshot} index={view.urls.index}
        selected={view.selected?.path} openFile={openFile} roles={roles} /></div>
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
      <Overview active={center === 'overview'} {...{ snapshot, urls: view.urls, graph: graph.data, roles, selectCenter, openFile }}
        paths={view.snapshot.paths} />
      <ProjectRoute active={center === 'route'} {...{ snapshot, urls: view.urls, openFile, selectCenter }} />
      <div id="code-content" role="tabpanel" aria-labelledby="code-mode-tab" className="center-code" hidden={center !== 'code'}>
        <FileView active={center === 'code'} selected={view.selected} paths={view.snapshot.paths} index={view.urls.index}
          {...{ snapshot, openFile, showTree, source }} />
      </div>
      <ImportGraph active={center === 'graph'} urls={view.urls} {...{ graph, openFile }} retryGraph={() => setAttempt(attempt + 1)} />
      <ExecutionFlow active={center === 'flow'} {...{ snapshot, urls: view.urls, openFile }} />
    </div>
  </div>;
}
