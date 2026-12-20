import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { followLink, requestJson, tabArrow, withQuery } from './api.js';
import { askAssistant } from './ask.js';
import { buildAskPrompt, CodeContextMenu, selectionLineRange } from './code-context-menu.jsx';
import { Fragments, Icon, InspectorIcon } from './icons.jsx';
import { isMarkdown, markdownAnchor, MarkdownPreview } from './markdown.jsx';
import { mountSplitter } from '../../codemap/static/splitter.mjs';
import { ExecutionFlow } from './flow.jsx';
import { Overview } from './overview.jsx';
import { ProjectRoute } from './route.jsx';
import { roleMap } from './repo-map.js';
import { getPlace, subscribePlace, togglePlace } from '../../codemap/static/inspector-place.mjs';
import { ROLES } from '../../codemap/static/dependency-layers.mjs';
import { DropdownMenu, MenuActionItem, MenuCheckboxItem, MenuDivider, MenuSection, ModuleCombobox, Tooltip } from './ui.jsx';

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
  const [ctxMenu, setCtxMenu] = useState(null);
  const codeRef = useRef(null);
  const [start, end] = selected?.range ?? [];
  const markdown = selected && isMarkdown(selected.path);
  const preview = markdown && (format?.file === selected ? format.preview : !start);
  const sourceText = useMemo(
    () => (selected?.fragments ?? []).map(([, part]) => part).join(''),
    [selected],
  );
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

  function handleCodeContextMenu(event) {
    if (!selected || preview) return;
    event.preventDefault();
    const { startLine, endLine, selectedText } = selectionLineRange(codeRef.current, sourceText, event.clientY);
    const { symbol, location, prompt } = buildAskPrompt({ path: selected.path, sourceText, startLine, endLine });
    const encodedPath = selected.path.split('/').map(encodeURIComponent).join('/');
    const lineHash = startLine === endLine ? `#L${startLine}` : `#L${startLine}-L${endLine}`;
    const githubUrl = snapshot?.repository && snapshot?.sha
      ? `https://github.com/${snapshot.repository}/blob/${snapshot.sha}/${encodedPath}${lineHash}`
      : selected.github_url;
    setCtxMenu({
      x: event.clientX,
      y: event.clientY,
      startLine,
      endLine,
      selectedText,
      symbol,
      location,
      prompt,
      githubUrl,
    });
  }

  function selectAllCode() {
    if (!codeRef.current) return;
    const selection = window.getSelection?.();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(codeRef.current);
    selection.removeAllRanges();
    selection.addRange(range);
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
        <Tooltip content="Показать выделенный фрагмент" side="bottom">
          <button className="command file-range-badge" type="button" onClick={scrollToRange}
            aria-label={`Выделены строки ${start === end ? start : `${start}–${end}`}. Нажмите, чтобы прокрутить к фрагменту`}>
            <span className="file-range-dot" aria-hidden="true" />
            <span>{rangeLabel}</span>
          </button>
        </Tooltip>
      )}
      <Tooltip content="Открыть на GitHub" side="bottom">
        <a className="command github-link" href={selected.github_url} target="_blank" rel="noopener noreferrer" aria-label="Открыть на GitHub">
          <span className="github-label">GitHub</span><Icon name="external" />
        </a>
      </Tooltip>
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
        : <div className="source-contents"
          style={start ? { '--range-offset': start - 1, '--range-length': end - start + 1 } : undefined}
          onContextMenu={handleCodeContextMenu}>
          {start && <span key={`${selected.path}:${start}-${end}`} id="cited-lines" className="source-range" aria-hidden="true" />}
          <pre className="source-gutter" aria-hidden="true">{renderGutter(selected.numbers)}</pre>
          <pre ref={codeRef} className="source-code"><code><Fragments parts={selected.fragments} /></code></pre>
        </div>}
    </div> : <p className="source-empty">Файл пуст.</p>}
    <CodeContextMenu
      open={Boolean(ctxMenu)}
      x={ctxMenu?.x ?? 0}
      y={ctxMenu?.y ?? 0}
      reference={ctxMenu ? { symbol: ctxMenu.symbol, startLine: ctxMenu.startLine, endLine: ctxMenu.endLine } : null}
      hasSelection={Boolean(ctxMenu?.selectedText)}
      githubUrl={ctxMenu?.githubUrl ?? ''}
      onAsk={() => ctxMenu && askAssistant(ctxMenu.prompt)}
      onCopy={() => ctxMenu?.selectedText && navigator.clipboard?.writeText(ctxMenu.selectedText).catch(() => {})}
      onCopyLocation={() => ctxMenu?.location && navigator.clipboard?.writeText(ctxMenu.location).catch(() => {})}
      onSelectAll={selectAllCode}
      onClose={() => setCtxMenu(null)}
    />
  </section>;
}

function ImportGraph({ active, urls, graph, retryGraph, openFile, graphDemo = false, onSelectGraphPath }) {
  const [module, setModule] = useState(null);
  const [moduleError, setModuleError] = useState('');
  const [helpOpen, setHelpOpen] = useState(false);
  const [viewOpen, setViewOpen] = useState(false);
  const [graphUi, setGraphUi] = useState({
    layoutMode: 'scheme',
    zoomPercent: 100,
    showNumbers: true,
    hasReadingOrder: false,
    showDescriptions: true,
    showTests: true,
    hasTests: false,
    showConfigs: true,
    hasConfigs: false,
    canReset: false,
    hasBlocks: false,
    allBlocksOpen: false,
    selectedPath: '',
    groups: [],
  });
  const place = useSyncExternalStore(subscribePlace, getPlace);
  const view = useRef(null);
  const help = useRef(null);
  const controllerRef = useRef(null);
  const navigation = useRef(openFile);
  const selectCallback = useRef(onSelectGraphPath);
  navigation.current = openFile;
  selectCallback.current = onSelectGraphPath;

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
    if (!module || !data?.nodes.length) return undefined;
    const controller = module.renderImportGraph(view.current, data, (url) => navigation.current(url), {
      managed: graphDemo,
      onStateChange: (next) => setGraphUi(next),
      onSelectPath: (path) => selectCallback.current?.(path),
    });
    controllerRef.current = controller;
    return () => {
      controllerRef.current = null;
      if (typeof controller === 'function') controller();
      else controller?.destroy?.();
    };
  }, [module, data, graphDemo]);

  const error = graph.error || moduleError;
  const pending = graph.pending || (active && !module && !moduleError);
  const helpPanel = (
    <div id="graph-help-panel" className="graph-help-panel" hidden={!helpOpen} ref={help}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && helpOpen) { event.stopPropagation(); setHelpOpen(false); }
      }}>
      <div className="graph-help-head">
        <strong>Справка по графу</strong>
        <button type="button" className="command graph-help-close" aria-label="Закрыть справку" onClick={() => setHelpOpen(false)}>
          <Icon name="close" strokeWidth={1.5} />
        </button>
      </div>
      <p>{data?.edges.length ? 'Стрелки ведут к импортируемым файлам. Размер узла показывает его связанность по PageRank.' : 'В снимке нет внутренних импортов.'}</p>
      <p>Нажмите на файл, чтобы увидеть его связи. Нажмите на стрелку — покажем код, которым два файла соединены.</p>
      <p>В режиме «Свободно» двойной клик раскрывает или сворачивает блок. Толщина стрелки показывает число импортов.</p>
      <div className="graph-key-slot" />
    </div>
  );
  const helpBlock = <div className="graph-help" ref={help} onKeyDown={(event) => {
    if (event.key === 'Escape' && helpOpen) { event.stopPropagation(); setHelpOpen(false); event.currentTarget.querySelector('button').focus(); }
  }}>
    <button className="command graph-help-button" type="button" aria-expanded={helpOpen} aria-controls="graph-help-panel" title="Справка" aria-label="Справка"
      onClick={() => setHelpOpen(!helpOpen)}><Icon name="help" strokeWidth={1.25} /><span>Справка</span></button>
    <div id="graph-help-panel" className="graph-help-panel" hidden={!helpOpen}>
      <p>{data?.edges.length ? 'Стрелки ведут к импортируемым файлам. Размер узла показывает его связанность по PageRank.' : 'В снимке нет внутренних импортов.'}</p>
      <p>Нажмите на файл, чтобы увидеть, с чем он связан. Нажмите на стрелку — покажем код, которым два файла соединены.</p>
      <p>В «Свободно» нажмите на блок, чтобы раскрыть его; кнопка «Свернуть» на рамке или двойной клик по ней сворачивают обратно. Толщина стрелки между блоками показывает число импортов. Пока блоки свёрнуты, видны только главные связи: остальные появляются при наведении на блок.</p>
      <p>Блоки можно двигать в любом режиме: у «Схемы» и «Свободно» своё расположение, и каждое запоминается. Названия блоков, роли файлов и группы в «Свободно» определяет ИИ по коду, а не по тому, сколько файлов импортируют модуль. Кнопка со стрелкой возвращает блоки текущего режима на исходные места.</p>
      <div className="graph-key-slot" />
    </div>
  </div>;

  return <div ref={view} id="graph-content" className="graph-view center-graph" role="tabpanel"
    aria-labelledby="graph-mode-tab" hidden={!active} tabIndex={0}>
    {graphDemo ? (
      <div className="graph-controls" role="toolbar" aria-label="Управление графом" hidden={!data?.nodes.length}>
        <ModuleCombobox
          groups={graphUi.groups}
          selectedPath={graphUi.selectedPath}
          onSelect={(path) => controllerRef.current?.selectModule(path)}
          onOpenCode={(path) => controllerRef.current?.openModule(path)}
          onFilterChange={(text) => controllerRef.current?.setFilterQuery(text)}
        />
        <span className="toolbar-divider" aria-hidden="true" />
        <div className="graph-layout graph-segmented" role="group" aria-label="Режим раскладки">
          <Tooltip content="Слои зависимостей сверху вниз" side="bottom">
            <button className="command" type="button" aria-pressed={graphUi.layoutMode === 'scheme'}
              onClick={() => controllerRef.current?.setLayout('scheme')}>Схема</button>
          </Tooltip>
          <Tooltip content="Логические блоки проекта" side="bottom">
            <button className="command" type="button" aria-pressed={graphUi.layoutMode === 'free'}
              onClick={() => controllerRef.current?.setLayout('free')}>Свободно</button>
          </Tooltip>
        </div>
        <div className="graph-toolbar-end">
          <div className="graph-zoom" role="group" aria-label="Масштаб графа">
            <Tooltip content="Уменьшить масштаб" side="bottom">
              <button className="command graph-zoom-out" type="button" aria-label="Уменьшить масштаб"
                onClick={() => controllerRef.current?.zoomBy(0.8)}>
                <Icon name="minus" strokeWidth={1.5} />
              </button>
            </Tooltip>
            <Tooltip content="Сбросить масштаб к 100%" side="bottom">
              <button className="command graph-zoom-pct" type="button" aria-label={`Масштаб ${graphUi.zoomPercent}%. Нажмите для сброса к 100%`}
                onClick={() => controllerRef.current?.setZoom(1)}>
                {graphUi.zoomPercent}%
              </button>
            </Tooltip>
            <Tooltip content="Увеличить масштаб" side="bottom">
              <button className="command graph-zoom-in" type="button" aria-label="Увеличить масштаб"
                onClick={() => controllerRef.current?.zoomBy(1.25)}>
                <Icon name="plus" strokeWidth={1.5} />
              </button>
            </Tooltip>
          </div>
          <span className="toolbar-divider" aria-hidden="true" />
          <Tooltip content="Уместить граф" side="bottom">
            <button className="command graph-fit" type="button" aria-label="Уместить граф"
              onClick={() => controllerRef.current?.fit()}>
              <Icon name="fit" strokeWidth={1.5} /><span className="graph-fit-label">Уместить</span>
            </button>
          </Tooltip>
          <span className="toolbar-divider" aria-hidden="true" />
          <DropdownMenu
            open={viewOpen}
            onOpenChange={setViewOpen}
            align="end"
            minWidth={256}
            ariaLabel="Настройки отображения графа"
            trigger={
              <button className="command graph-view-trigger" type="button" aria-label="Вид и настройки графа">
                <Icon name="sliders" strokeWidth={1.5} />
                <span>Вид</span>
                <Icon name="chevronDown" className="more-chevron" strokeWidth={1.5} />
              </button>
            }
          >
            <MenuSection title="Отображение">
              {graphUi.hasReadingOrder && (
                <MenuCheckboxItem
                  checked={graphUi.showNumbers}
                  label="Показывать порядок чтения"
                  description="Номера модулей от точки входа к зависимостям"
                  onSelect={(next) => controllerRef.current?.setShowNumbers(next)}
                />
              )}
              <MenuCheckboxItem
                checked={graphUi.showDescriptions}
                label="Показывать описания модулей"
                description="Краткая роль или назначение под именем файла"
                onSelect={(next) => controllerRef.current?.setShowDescriptions(next)}
              />
              {graphUi.hasTests && (
                <MenuCheckboxItem
                  checked={graphUi.showTests}
                  label="Отображать тесты"
                  description="Показывать тестовые файлы на графе"
                  onSelect={(next) => controllerRef.current?.setShowTests(next)}
                />
              )}
              {graphUi.hasConfigs && (
                <MenuCheckboxItem
                  checked={graphUi.showConfigs}
                  label="Отображать конфигурацию"
                  description="Файлы настроек и констант"
                  onSelect={(next) => controllerRef.current?.setShowConfigs(next)}
                />
              )}
            </MenuSection>
            <MenuDivider />
            <MenuSection title="Действия">
              {graphUi.hasBlocks && (
                <MenuActionItem
                  icon="layers"
                  label={graphUi.allBlocksOpen ? 'Свернуть все блоки' : 'Развернуть все блоки'}
                  onSelect={() => { controllerRef.current?.toggleAllBlocks(); setViewOpen(false); }}
                />
              )}
              <MenuActionItem
                icon="reset"
                label="Сбросить расположение"
                description={graphUi.canReset ? 'Вернуть узлы текущего режима на исходные места' : 'Узлы находятся на исходных местах'}
                disabled={!graphUi.canReset}
                onSelect={() => { controllerRef.current?.resetLayout(); setViewOpen(false); }}
              />
              <MenuActionItem
                icon="panel"
                label={place === 'right' ? 'Инспектор: в правой панели' : 'Инспектор: под графом'}
                description="Нажмите, чтобы перенести описание выбранного узла"
                onSelect={() => { togglePlace(); setViewOpen(false); }}
              />
              <MenuActionItem
                icon="help"
                label="Справка и легенда"
                active={helpOpen}
                onSelect={() => { setHelpOpen((current) => !current); setViewOpen(false); }}
              />
            </MenuSection>
          </DropdownMenu>
        </div>
        {helpPanel}
      </div>
    ) : (
      <form className="graph-controls" hidden={!data?.nodes.length}>
        <label className="sr-only" htmlFor="graph-query">Найти модуль</label>
        <input id="graph-query" name="graph-query" type="search" placeholder="Поиск…" autoComplete="off" />
        <div className="graph-layout" role="group" aria-label="Как показать файлы">
          <button className="command" type="button" data-layout="scheme" aria-pressed="true" title="Слои: сверху файлы, которые подключают другие, внизу — на что все опираются. Линии с прямыми углами, номера на углах блоков. Блоки можно двигать, линии перестроятся">Схема</button>
          <button className="command" type="button" data-layout="free" aria-pressed="false" title="Карта блоков: файлы собраны в логические части проекта (их определяет ИИ, без него — по папкам). Нажмите на блок, чтобы узнать о нём; нажмите дважды, чтобы раскрыть">Свободно</button>
        </div>
        <button className="command graph-blocks" type="button" title="Раскрыть или свернуть все блоки карты" hidden>Развернуть всё</button>
        <button className="command graph-order" type="button" aria-pressed="true" title="Номера показывают, в каком порядке удобно читать файлы: сверху вниз">Номера</button>
        <details className="graph-more">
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
        {helpBlock}
      </form>
    )}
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

export function Workbench({ view, snapshot, center, selectCenter, openFile, showTree, source, error, graphDemo = false, treeOpen = true, onGraphStats, graphSelectedPath = '', onSelectGraphPath, onGraphRoles }) {
  const tree = useRef(null);
  const [graph, setGraph] = useState({ data: null, error: '', pending: true });
  const [attempt, setAttempt] = useState(0);
  const roles = useMemo(() => roleMap(graph.data), [graph.data]);
  useEffect(() => {
    onGraphStats?.(graph.data ? { nodes: graph.data.nodes.length, edges: graph.data.edges.length } : null);
    onGraphRoles?.(roles);
  }, [graph.data, roles]);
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
    <nav ref={tree} className="file-browser" aria-labelledby="files-title" hidden={graphDemo && !treeOpen}>
      <div ref={handle} className="tree-resize" />
      <div className="pane-heading tree-heading"><h2 id="files-title">Файлы</h2><span className="file-count" title="Всего файлов">{view.snapshot.paths.length}</span></div>
      <div className="tree-scroll"><FileTree directory={view.tree} snapshot={snapshot} index={view.urls.index}
        selected={center === 'graph' && graphSelectedPath ? graphSelectedPath : view.selected?.path} openFile={openFile} roles={roles} /></div>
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
      <ImportGraph active={center === 'graph'} urls={view.urls} {...{ graph, openFile, graphDemo, onSelectGraphPath }} retryGraph={() => setAttempt(attempt + 1)} />
      <ExecutionFlow active={center === 'flow'} {...{ snapshot, urls: view.urls, openFile }} />
    </div>
  </div>;
}
