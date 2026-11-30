import cytoscape from '../../codemap/static/vendor/cytoscape.esm.min.mjs';
import { fileRole, plural, readingOrder, ROLES } from '../../codemap/static/dependency-layers.mjs';
import { importScope, layoutImports, routeImports } from '../../codemap/static/graph-layout.mjs';
import { filterGraph } from './graph-filters.js';

function graphStyle(canvas) {
  const colors = getComputedStyle(canvas);
  const token = (name, fallback) => colors.getPropertyValue(name).trim() || fallback;
  const mono = token('--mono').split(',')[0].replaceAll("'", '');
  return [
    {
      selector: 'node.file-node',
      style: {
        shape: 'round-rectangle', width: 'data(width)', height: 'data(height)',
        label: 'data(label)', color: token('--ink'), 'font-family': mono, 'font-size': 14,
        'text-valign': 'center', 'text-halign': 'center', 'text-wrap': 'ellipsis',
        'text-max-width': (node) => node.data('width') - 22, 'min-zoomed-font-size': 7,
        'background-color': token('--selected'), 'border-color': token('--accent'), 'border-width': 1.5,
      },
    },
    {
      selector: 'node.directory',
      style: {
        shape: 'round-rectangle', padding: 12, 'compound-sizing-wrt-labels': 'exclude',
        'background-color': token('--toolbar'), 'background-opacity': .65,
        'border-color': token('--line'), 'border-width': 1,
        label: 'data(label)', color: token('--muted'), 'font-family': mono, 'font-size': 11,
        'text-valign': 'top', 'text-margin-y': -2, 'text-wrap': 'ellipsis', 'text-max-width': 175,
        'min-zoomed-font-size': 7, events: 'no',
      },
    },
    ...Object.keys(ROLES).map((role) => ({
      selector: 'node.role-' + role,
      style: { 'background-color': token('--role-' + role + '-bg', token('--selected')), 'border-color': token('--role-' + role, token('--accent')) },
    })),
    {
      selector: 'node.is-hovered',
      style: { 'border-color': token('--accent'), 'border-width': 3, 'z-index': 2 },
    },
    {
      selector: 'node.is-focused',
      style: {
        'background-color': token('--selected'), 'border-color': token('--accent'),
        'border-width': 3.5, color: token('--selected-ink'), 'font-weight': 700,
      },
    },
    {
      selector: 'edge',
      style: {
        width: 1.75, 'curve-style': 'bezier', 'control-point-step-size': 46,
        'line-color': token('--control-line'), 'target-arrow-shape': 'triangle',
        'target-arrow-color': token('--control-line'), 'arrow-scale': 1.3,
        'target-distance-from-node': 4,
      },
    },
    {
      selector: 'edge.is-related',
      style: { width: 2.5, 'line-color': token('--accent'), 'target-arrow-color': token('--accent') },
    },
    {
      selector: 'edge.is-hovered',
      style: { width: 3.25, 'line-color': token('--accent'), 'target-arrow-color': token('--accent'), 'z-index': 3 },
    },
    {
      selector: 'edge.is-routed',
      style: {
        'curve-style': 'round-segments', 'edge-distances': 'node-position',
        'segment-weights': (edge) => edge.data('route').weights,
        'segment-distances': (edge) => edge.data('route').distances,
        'segment-radii': 12,
      },
    },
    {
      selector: 'edge.is-picked',
      style: {
        width: 3.5, 'line-color': token('--accent'), 'target-arrow-color': token('--accent'),
        'arrow-scale': 1.4, 'underlay-color': token('--accent'), 'underlay-opacity': .18, 'underlay-padding': 5,
        label: 'data(label)', 'font-size': 11, 'font-family': mono, color: token('--selected-ink'),
        'text-background-color': token('--surface'), 'text-background-opacity': 1, 'text-background-padding': 3,
        'text-background-shape': 'roundrectangle', 'text-wrap': 'ellipsis', 'text-max-width': 150, 'min-zoomed-font-size': 7,
      },
    },
  ];
}

const base = (path) => path.split('/').at(-1);
const directory = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const files = (count) => `${count} ${plural(count, 'файл', 'файла', 'файлов')}`;
const links = (count) => `${count} ${plural(count, 'связь', 'связи', 'связей')}`;

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function edgeLabel(names) {
  const shown = names.slice(0, 2).join(', ');
  return names.length > 2 ? `${shown} +${names.length - 2}` : shown;
}

function createKey(roles) {
  const key = element('ul', 'graph-key');
  key.setAttribute('aria-label', 'Легенда графа');
  key.append(element('li', 'graph-key-item', '→ Импортирует'));
  const shortNames = { middle: 'Модуль', alone: 'Изолированный' };
  for (const role of roles) {
    const item = element('li', 'graph-key-item');
    const swatch = element('i', 'graph-swatch role-' + role);
    swatch.setAttribute('aria-hidden', 'true');
    item.title = ROLES[role].hint;
    item.append(swatch, shortNames[role] ?? ROLES[role].title);
    key.append(item);
  }
  return key;
}

function directoryGroups(paths, positions, layered, direction) {
  const groups = new Map();
  const parents = new Map();
  for (const path of paths) {
    const folder = directory(path);
    // Split frames by layer so a directory spanning multiple layers cannot cover unrelated nodes.
    const rank = layered ? positions.get(path)[direction === 'vertical' ? 'y' : 'x'] : '';
    const group = JSON.stringify([folder, rank]);
    const id = `directory:${group}/`;
    if (!groups.has(group)) groups.set(group, {
      group: 'nodes', classes: 'directory', data: { id, label: folder || 'Корень' },
    });
    parents.set(path, id);
  }
  return { folders: [...groups.values()], parents };
}

export function renderImportGraph(view, { nodes, edges }, {
  selectedPath: initialPath, onSelect, onEdgeSelect, openFile,
}) {
  const canvas = view.querySelector('.graph-canvas');
  const controls = view.querySelector('.graph-controls');
  const picker = controls.elements.file;
  const query = controls.elements['graph-query'];
  const layout = controls.elements.layout;
  const direction = controls.elements.direction;
  const depthSelect = controls.elements.depth;
  const tests = controls.elements.tests;
  const isolated = controls.elements.isolated;
  const directories = controls.elements.directories;
  const order = controls.elements.readingOrder;
  const open = controls.querySelector('button[type="submit"]');
  const fitButton = view.querySelector('.graph-fit');
  const zoomIn = view.querySelector('.graph-zoom-in');
  const zoomOut = view.querySelector('.graph-zoom-out');
  const zoomLevel = view.querySelector('.graph-zoom-level');
  const status = view.querySelector('.graph-selection-status');
  const summary = view.querySelector('.graph-scope-summary');
  const keySlot = view.querySelector('.graph-key-slot');
  const listeners = new AbortController();
  const { signal } = listeners;

  const paths = nodes.map(({ path }) => path);
  const importers = new Map(paths.map((path) => [path, new Set()]));
  const imports = new Map(paths.map((path) => [path, new Set()]));
  for (const { source, target } of edges) {
    importers.get(target).add(source);
    imports.get(source).add(target);
  }
  const roles = new Map(paths.map((path) => [path, fileRole(path, importers.get(path).size, imports.get(path).size)]));
  const readingNumbers = new Map(readingOrder(paths, edges).map((path, index) => [path, index + 1]));
  order.closest('label').hidden = readingNumbers.size < 2;

  const nodeLabel = (path) => {
    const number = order.checked && readingNumbers.size > 1 ? readingNumbers.get(path) : undefined;
    return number ? `${number} · ${base(path)}` : base(path);
  };
  const weight = ({ path, rank }) => rank ?? importers.get(path).size;
  const weights = nodes.map(weight);
  const minWeight = Math.min(...weights);
  const maxWeight = Math.max(...weights);
  const nodeElements = new Map(nodes.map((node) => {
    const { path, file_url: url } = node;
    const ratio = maxWeight > minWeight ? Math.sqrt((weight(node) - minWeight) / (maxWeight - minWeight)) : 0;
    return [path, {
      group: 'nodes',
      classes: 'file-node role-' + roles.get(path),
      data: { id: path, url, width: 164 + ratio * 40, height: 48 + ratio * 10 },
    }];
  }));
  const edgeElements = new Map(edges.map((edge, index) => [edge, {
    group: 'edges',
    data: { id: `import-${index}`, source: edge.source, target: edge.target, index, label: edgeLabel(edge.names) },
  }]));

  const graph = cytoscape({
    container: canvas,
    layout: { name: 'preset', fit: false },
    minZoom: .005,
    maxZoom: 2,
    autounselectify: true,
    boxSelectionEnabled: false,
    style: graphStyle(canvas),
  });
  const recolor = () => graph.style(graphStyle(canvas)).update();
  const themeObserver = new MutationObserver(recolor);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-contrast: more)').addEventListener('change', recolor, { signal });

  const cose = { name: 'cose', animate: false, fit: false, componentSpacing: 58, idealEdgeLength: 140 };
  let path = nodeElements.has(initialPath) ? initialPath : '';
  let depth = layout.value === 'cose' ? 'all' : 1;
  let pickedEdge = null;
  let centerPath = '';
  let scope;
  let focus = '';
  let candidates = paths;
  let freePositions;
  let pendingFit = true;
  let viewport;
  let hovered = graph.collection();
  const percent = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 });

  function updateZoom() {
    zoomLevel.textContent = percent.format(graph.zoom());
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    graph.resize();
    if (pendingFit) {
      pendingFit = false;
      fit(true);
    } else if (viewport && (width !== viewport.width || height !== viewport.height)) {
      graph.panBy({ x: (width - viewport.width) / 2, y: (height - viewport.height) / 2 });
    }
    viewport = { width, height };
    graph.forceRender();
  }

  function fit(initial = false) {
    if (!canvas.clientWidth || !canvas.clientHeight || !graph.nodes('.file-node').length) return;
    if (initial && focus) {
      const selected = graph.getElementById(focus);
      const { x, y } = selected.position();
      const { x1, y1, x2, y2 } = graph.elements().boundingBox();
      const horizontal = 2 * Math.max(x - x1, x2 - x, 1);
      const vertical = 2 * Math.max(y - y1, y2 - y, 1);
      const level = Math.min(1.15, (canvas.clientWidth - 52) / horizontal, (canvas.clientHeight - 52) / vertical);
      graph.zoom(Math.max(.55, level));
      graph.center(selected);
      return;
    }
    graph.fit(graph.elements(), 30);
    if (graph.zoom() > 1.15) {
      graph.zoom(1.15);
      graph.center();
    }
  }

  function updatePicker() {
    const search = query.value.trim().toLowerCase();
    const matches = candidates.filter((candidate) => candidate.toLowerCase().includes(search));
    picker.replaceChildren(new Option(matches.length ? 'Выберите файл' : 'Файлы не найдены', ''),
      ...matches.map((candidate) => new Option(candidate, candidate)));
    picker.disabled = !matches.length;
    picker.value = matches.includes(path) ? path : '';
    open.disabled = !picker.value;
    return matches;
  }

  function updateStatus() {
    const search = query.value.trim();
    if (pickedEdge) status.textContent = `${pickedEdge.source} → ${pickedEdge.target}`;
    else if (search && picker.disabled) status.textContent = 'Файлы не найдены.';
    else status.textContent = path;
  }

  function clearEdge() {
    if (!pickedEdge) return false;
    graph.getElementById(edgeElements.get(pickedEdge).data.id).removeClass('is-picked');
    pickedEdge = null;
    updateStatus();
    return true;
  }

  function setEdge(edge) {
    if (edge === pickedEdge) return;
    clearEdge();
    if (!edge) return;
    const definition = edgeElements.get(edge);
    const element = definition && graph.getElementById(definition.data.id);
    if (!element?.length) return;
    pickedEdge = edge;
    element.addClass('is-picked');
    updateStatus();
  }

  function clearHover() {
    hovered.removeClass('is-hovered');
    hovered = graph.collection();
    canvas.style.cursor = '';
    canvas.removeAttribute('title');
  }

  function rebuildGraph({ keepFreePositions }) {
    const layered = layout.value === 'layers';
    const options = {
      focus, direction: direction.value, groupByDirectory: directories.checked,
      viewportWidth: canvas.clientWidth || viewport?.width,
      viewportHeight: canvas.clientHeight || viewport?.height,
    };
    const positions = layoutImports(scope.paths, scope.edges, options);
    const routes = layered
      ? routeImports(positions, scope.edges, (candidate) => nodeElements.get(candidate).data, options)
      : new Map();
    const grouping = directories.checked
      ? directoryGroups(scope.paths, positions, layered, direction.value)
      : null;
    const previousEdge = pickedEdge;
    pickedEdge = null;
    if (!keepFreePositions) freePositions = null;
    graph.batch(() => {
      clearHover();
      graph.elements().remove();
      if (grouping) graph.add(grouping.folders);
      graph.add(scope.paths.map((candidate) => {
        const definition = nodeElements.get(candidate);
        return {
          ...definition,
          data: { ...definition.data, label: nodeLabel(candidate), parent: grouping?.parents.get(candidate) },
          position: { ...((!layered && freePositions?.get(candidate)) || positions.get(candidate)) },
        };
      }));
      graph.add(scope.edges.map((edge) => {
        const definition = edgeElements.get(edge);
        const route = routes.get(edge);
        return route ? { ...definition, classes: 'is-routed', data: { ...definition.data, route } } : definition;
      }));
      if (layered) graph.nodes().ungrabify();
    });
    if (!layered && !freePositions && scope.paths.length > 1) graph.layout(cose).run();
    setEdge(previousEdge);
    if (previousEdge && !pickedEdge) onEdgeSelect?.(null);
    pendingFit = true;
  }

  function showScope({ relayout = false, keepFreePositions = false } = {}) {
    const nextFocus = path && depth !== 'all' ? path : '';
    const filtered = filterGraph(paths, edges, path, { showTests: tests.checked, showIsolated: isolated.checked, roles });
    candidates = filtered.paths;
    const next = importScope(filtered.paths, filtered.edges, nextFocus, depth);
    const scopeChanged = !scope || next.paths.length !== scope.paths.length ||
      next.paths.some((candidate, index) => candidate !== scope.paths[index]);
    relayout ||= scopeChanged || focus !== nextFocus;
    focus = nextFocus;
    scope = next;
    if (relayout) rebuildGraph({ keepFreePositions: keepFreePositions && !scopeChanged });

    const selected = graph.getElementById(path);
    graph.batch(() => {
      graph.nodes('.is-focused').removeClass('is-focused');
      graph.edges('.is-related').removeClass('is-related');
      selected.addClass('is-focused');
      selected.connectedEdges().addClass('is-related');
    });

    for (const option of depthSelect.options) option.disabled = !path && option.value !== 'all';
    depthSelect.value = focus ? String(depth) : 'all';
    direction.disabled = layout.value !== 'layers';
    updatePicker();
    updateStatus();
    const usedRoles = new Set(scope.paths.map((file) => roles.get(file)));
    keySlot.replaceChildren(...(scope.paths.length ? [createKey(Object.keys(ROLES).filter((role) => usedRoles.has(role)))] : []));
    if (!scope.paths.length) summary.textContent = 'Фильтры скрывают все файлы.';
    else if (!edges.length) summary.textContent = 'В снимке нет внутренних импортов.';
    else if (!scope.edges.length && focus) summary.textContent = 'У файла нет видимых связей.';
    else summary.textContent = `${files(scope.paths.length)} · ${links(scope.edges.length)}`;
    if (pendingFit) resize();
  }

  function centerSelection() {
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    graph.zoom(Math.max(graph.zoom(), .72));
    graph.center(graph.getElementById(path));
  }

  function setSelected(selected) {
    const nextPath = nodeElements.has(selected) ? selected : '';
    if (nextPath === path) return;
    if (clearEdge()) onEdgeSelect?.(null);
    path = nextPath;
    showScope();
    if (centerPath === path) centerSelection();
    centerPath = '';
  }

  function choosePath(selected, center) {
    if (!selected) return;
    if (clearEdge()) onEdgeSelect?.(null);
    centerPath = center && selected !== path ? selected : '';
    if (center && selected === path) centerSelection();
    picker.value = path;
    onSelect?.(selected);
  }

  function zoom(factor) {
    const level = Math.min(graph.maxZoom(), Math.max(graph.minZoom(), graph.zoom() * factor));
    graph.zoom({ level, renderedPosition: { x: graph.width() / 2, y: graph.height() / 2 } });
  }

  graph.on('tap', (event) => {
    if (event.target === graph && clearEdge()) onEdgeSelect?.(null);
  });
  graph.on('tap', '.file-node', (event) => choosePath(event.target.id(), false));
  graph.on('tap', 'edge', (event) => {
    const edge = edges[event.target.data('index')];
    setEdge(edge);
    onEdgeSelect?.(edge);
  });
  graph.on('mouseover', '.file-node, edge', (event) => {
    clearHover();
    const target = event.target;
    hovered = target.isNode() ? target.closedNeighborhood() : target.union(target.connectedNodes());
    hovered.addClass('is-hovered');
    canvas.style.cursor = 'pointer';
    if (target.isNode()) canvas.title = target.id();
  });
  graph.on('mouseout', '.file-node, edge', clearHover);
  graph.on('zoom', updateZoom);

  query.addEventListener('input', () => {
    updatePicker();
    updateStatus();
  }, { signal });
  query.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    const [first] = updatePicker();
    if (query.value.trim() && first) choosePath(first, true);
    if (picker.getClientRects().length && !picker.disabled) picker.focus();
  }, { signal });
  picker.addEventListener('change', () => choosePath(picker.value, true), { signal });
  layout.addEventListener('change', () => {
    if (layout.value === 'layers') {
      freePositions = new Map(graph.nodes('.file-node').map((node) => [node.id(), { ...node.position() }]));
    } else {
      depth = 'all';
    }
    showScope({ relayout: true, keepFreePositions: true });
  }, { signal });
  depthSelect.addEventListener('change', () => {
    depth = depthSelect.value === 'all' ? 'all' : Number(depthSelect.value);
    const switchLayout = depth !== 'all' && layout.value === 'cose';
    if (switchLayout) layout.value = 'layers';
    showScope({ relayout: switchLayout });
  }, { signal });
  direction.addEventListener('change', () => showScope({ relayout: true, keepFreePositions: true }), { signal });
  directories.addEventListener('change', () => showScope({ relayout: true }), { signal });
  for (const filter of [tests, isolated]) filter.addEventListener('change', () => showScope(), { signal });
  order.addEventListener('change', () => {
    graph.batch(() => graph.nodes('.file-node').forEach((node) => node.data('label', nodeLabel(node.id()))));
  }, { signal });
  controls.addEventListener('submit', (event) => {
    event.preventDefault();
    if (picker.value) openFile(nodeElements.get(picker.value).data.url);
  }, { signal });
  fitButton.addEventListener('click', () => fit(), { signal });
  zoomIn.addEventListener('click', () => zoom(1.25), { signal });
  zoomOut.addEventListener('click', () => zoom(.8), { signal });

  showScope();
  updateZoom();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  return {
    resize,
    setSelected,
    setEdge,
    destroy() {
      keySlot.replaceChildren();
      listeners.abort();
      observer.disconnect();
      themeObserver.disconnect();
      graph.destroy();
    },
  };
}
