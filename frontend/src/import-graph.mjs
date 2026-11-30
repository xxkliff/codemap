import cytoscape from '../../codemap/static/vendor/cytoscape.esm.min.mjs';
import { fileRole, plural, readingOrder, ROLES } from '../../codemap/static/dependency-layers.mjs';
import { importScope, layoutImports, routeImports } from '../../codemap/static/graph-layout.mjs';

function graphStyle(canvas) {
  const colors = getComputedStyle(canvas);
  const token = (name, fallback) => colors.getPropertyValue(name).trim() || fallback;
  const mono = token('--mono').split(',')[0].replaceAll("'", '');
  return [
    {
      selector: 'node',
      style: {
        shape: 'round-rectangle', width: 'data(width)', height: 'data(height)',
        label: 'data(label)', color: token('--ink'), 'font-family': mono, 'font-size': 14,
        'text-valign': 'center', 'text-halign': 'center', 'text-wrap': 'ellipsis',
        'text-max-width': (node) => node.data('width') - 22, 'min-zoomed-font-size': 7,
        'background-color': token('--selected'), 'border-color': token('--accent'), 'border-width': 1.5,
      },
    },
    ...Object.keys(ROLES).map((role) => ({
      selector: 'node.role-' + role,
      style: { 'background-color': token('--role-' + role + '-bg', token('--selected')), 'border-color': token('--role-' + role, token('--accent')) },
    })),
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
  for (const role of roles) {
    const item = element('li', 'graph-key-item');
    const name = element('span', 'graph-key-name');
    const swatch = element('i', 'graph-swatch role-' + role);
    swatch.setAttribute('aria-hidden', 'true');
    name.append(swatch, ROLES[role].title);
    item.append(name, element('span', 'graph-key-hint', ROLES[role].hint));
    key.append(item);
  }
  return key;
}

export function renderImportGraph(view, { nodes, edges }, {
  selectedPath: initialPath, onSelect, onEdgeSelect, openFile,
}) {
  const canvas = view.querySelector('.graph-canvas');
  const controls = view.querySelector('.graph-controls');
  const picker = controls.elements.file;
  const query = controls.elements['graph-query'];
  const layout = controls.elements.layout;
  const open = controls.querySelector('button[type="submit"]');
  const fitButton = view.querySelector('.graph-fit');
  const zoomIn = view.querySelector('.graph-zoom-in');
  const zoomOut = view.querySelector('.graph-zoom-out');
  const status = view.querySelector('.graph-selection-status');
  const summary = view.querySelector('.graph-scope-summary');
  const depthButtons = Array.from(view.querySelectorAll('[data-graph-depth]'));
  const orderButton = view.querySelector('.graph-order');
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
  const usedRoles = new Set(roles.values());
  const key = createKey(Object.keys(ROLES).filter((role) => usedRoles.has(role)));
  view.querySelector('.graph-key-slot')?.replaceChildren(key);
  const readingNumbers = new Map(readingOrder(paths, edges).map((path, index) => [path, index + 1]));
  let showNumbers = Boolean(orderButton) && readingNumbers.size > 1;
  if (orderButton) {
    orderButton.hidden = readingNumbers.size < 2;
    orderButton.setAttribute('aria-pressed', String(showNumbers));
  }

  const nodeLabel = (path) => {
    const number = showNumbers ? readingNumbers.get(path) : undefined;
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
      classes: 'role-' + roles.get(path),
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

  const cose = { name: 'cose', animate: false, fit: false, componentSpacing: 54, idealEdgeLength: 104 };
  let path = nodeElements.has(initialPath) ? initialPath : '';
  let depth = 1;
  let pickedEdge = null;
  let centerPath = '';
  let scope;
  let fullGraph;
  let layeredPositions;
  let freePositions;
  let pendingFit = true;
  let viewport;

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
    if (!canvas.clientWidth || !canvas.clientHeight || !graph.nodes().length) return;
    graph.fit(graph.elements(), 30);
    const selected = graph.getElementById(path);
    if (graph.zoom() > 1.15) {
      graph.zoom(1.15);
      graph.center();
    } else if (initial && path && depth !== 'all' && graph.zoom() < .72) {
      graph.zoom(.72);
      graph.center(selected);
    }
  }

  function updatePicker() {
    const search = query.value.trim().toLowerCase();
    const matches = paths.filter((candidate) => candidate.toLowerCase().includes(search));
    picker.replaceChildren(new Option(matches.length ? 'Выберите файл' : 'Файлы не найдены', ''),
      ...matches.map((candidate) => new Option(candidate, candidate)));
    picker.disabled = !matches.length;
    picker.value = matches.includes(path) ? path : '';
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

  function placeNodes() {
    const graphNodes = graph.nodes();
    const layered = layout.value === 'layers';
    graph.edges('[route]').toggleClass('is-routed', layered);
    if (layered) {
      graphNodes.ungrabify().positions((node) => layeredPositions.get(node.id()));
    } else {
      graphNodes.grabify();
      if (freePositions) graphNodes.positions((node) => freePositions.get(node.id()));
      else if (graphNodes.length > 1) graph.layout(cose).run();
    }
  }

  function showScope() {
    const activeDepth = path ? depth : 'all';
    const showAll = activeDepth === 'all';
    const next = importScope(paths, edges, path, activeDepth);
    const scopeChanged = !scope || next.paths.length !== scope.paths.length ||
      next.paths.some((candidate, index) => candidate !== scope.paths[index]);
    if (showAll !== fullGraph) pendingFit = true;
    fullGraph = showAll;
    scope = next;
    if (scopeChanged) {
      layeredPositions = layoutImports(scope.paths, scope.edges);
      const routes = routeImports(layeredPositions, scope.edges, (candidate) => nodeElements.get(candidate).data);
      freePositions = null;
      graph.batch(() => {
        graph.elements().remove();
        graph.add(scope.paths.map((candidate) => {
          const definition = nodeElements.get(candidate);
          return {
            ...definition,
            data: { ...definition.data, label: nodeLabel(candidate) },
            position: { ...layeredPositions.get(candidate) },
          };
        }));
        graph.add(scope.edges.map((edge) => {
          const definition = edgeElements.get(edge);
          const route = routes.get(edge);
          return route ? { ...definition, data: { ...definition.data, route } } : definition;
        }));
      });
      placeNodes();
      pendingFit = true;
    }

    const selected = graph.getElementById(path);
    graph.batch(() => {
      graph.nodes('.is-focused').removeClass('is-focused');
      graph.edges('.is-related').removeClass('is-related');
      selected.addClass('is-focused');
      selected.connectedEdges().addClass('is-related');
    });

    for (const button of depthButtons) {
      const isFull = button.dataset.graphDepth === 'all';
      button.disabled = !path && !isFull;
      button.setAttribute('aria-pressed', String(button.dataset.graphDepth === String(activeDepth)));
    }
    open.disabled = !path;
    updatePicker();
    updateStatus();
    if (summary) {
      if (!edges.length) summary.textContent = 'В снимке нет внутренних импортов.';
      else if (!scope.edges.length && !showAll) summary.textContent = 'У файла нет внутренних связей.';
      else summary.textContent = `${files(scope.paths.length)} · ${links(scope.edges.length)}`;
    }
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
  graph.on('tap', 'node', (event) => choosePath(event.target.id(), false));
  graph.on('tap', 'edge', (event) => {
    const edge = edges[event.target.data('index')];
    setEdge(edge);
    onEdgeSelect?.(edge);
  });
  graph.on('mouseover', 'node, edge', () => { canvas.style.cursor = 'pointer'; });
  graph.on('mouseout', 'node, edge', () => { canvas.style.cursor = ''; });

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
      freePositions = new Map(graph.nodes().map((node) => [node.id(), { ...node.position() }]));
    }
    placeNodes();
    pendingFit = true;
    resize();
  }, { signal });
  controls.addEventListener('submit', (event) => {
    event.preventDefault();
    if (path) openFile(graph.getElementById(path).data('url'));
  }, { signal });
  for (const button of depthButtons) {
    button.addEventListener('click', () => {
      const value = button.dataset.graphDepth;
      const nextDepth = value === 'all' ? value : Number(value);
      if (nextDepth === depth) return;
      if (clearEdge()) onEdgeSelect?.(null);
      depth = nextDepth;
      showScope();
    }, { signal });
  }
  orderButton?.addEventListener('click', () => {
    showNumbers = !showNumbers;
    orderButton.setAttribute('aria-pressed', String(showNumbers));
    graph.batch(() => graph.nodes().forEach((node) => node.data('label', nodeLabel(node.id()))));
  }, { signal });
  fitButton.addEventListener('click', () => fit(), { signal });
  zoomIn.addEventListener('click', () => zoom(1.25), { signal });
  zoomOut.addEventListener('click', () => zoom(.8), { signal });

  showScope();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  return {
    resize,
    setSelected,
    setEdge,
    destroy() {
      key.remove();
      listeners.abort();
      observer.disconnect();
      themeObserver.disconnect();
      graph.destroy();
    },
  };
}
