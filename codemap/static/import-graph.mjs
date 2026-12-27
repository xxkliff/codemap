import cytoscape from './vendor/cytoscape.esm.min.mjs';
import { getPlace, subscribePlace, revealInspector } from './inspector-place.mjs';
import { dependencyLayers, impactOf, layoutNumbers, loadOrder, fileRole, plural, readingOrder, ROLES } from './dependency-layers.mjs';
import { mountSplitter } from './splitter.mjs';
import { createEdgeView } from './edge-code.mjs';
import { nodeCardImage, positionOf, bendsAsSegments, distanceToPolyline, folderLabel, routeEdges } from './graph-layout.mjs';
import { CARD, LARGE_PROJECT, blockCard, blockFiles, blockId, blockLinks, buildBlocks, bundleEdges, layoutBlocks, strongLinks } from './block-map.mjs';

function graphStyle(canvas) {
  const colors = getComputedStyle(canvas);
  const token = (name, fallback) => colors.getPropertyValue(name).trim() || fallback;
  return [
    {
      selector: 'node[width]',
      style: {
        shape: 'round-rectangle', width: 'data(width)', height: 'data(height)',
        label: '',
        'background-color': token('--node-surface', token('--surface', '#282c34')),
        'border-color': token('--node-border', token('--border-strong', '#434957')),
        'border-width': 1,
        'underlay-opacity': 0,
      },
    },
    {
      selector: 'node.has-card',
      style: {
        'background-image': 'data(cardFace)',
        'background-fit': 'none',
        'background-clip': 'node',
        'background-width': '100%',
        'background-height': '100%',
      },
    },
    {
      selector: 'edge',
      style: {
        width: 1.35, opacity: .58, 'curve-style': 'bezier',
        'line-color': token('--edge-default', token('--control-line', '#636b7b')),
        'target-arrow-shape': 'triangle',
        'target-arrow-color': token('--edge-default', token('--control-line', '#636b7b')),
        'arrow-scale': .85,
        'underlay-opacity': 0,
      },
    },
    { selector: 'node.is-muted', style: { opacity: .54 } },
    { selector: 'node.is-faint', style: { opacity: .54 } },
    { selector: 'edge.is-muted', style: { opacity: .22 } },
    { selector: 'edge.is-faint', style: { opacity: .22 } },
    {
      selector: 'edge.is-peek',
      style: {
        width: 1.7, opacity: .9,
        'line-color': token('--ink', '#e6e8ec'),
        'target-arrow-color': token('--ink', '#e6e8ec'),
        'arrow-scale': .9, 'z-index': 2, 'underlay-opacity': 0,
      },
    },
    {
      selector: 'edge.is-related',
      style: {
        width: 2, opacity: .95,
        'line-color': token('--accent', '#6ea8ff'),
        'target-arrow-color': token('--accent', '#6ea8ff'),
        'arrow-scale': .95, 'z-index': 3, 'underlay-opacity': 0,
      },
    },
    {
      selector: 'edge.is-picked',
      style: {
        width: 2.35, opacity: 1,
        'line-color': token('--accent', '#6ea8ff'),
        'target-arrow-color': token('--accent', '#6ea8ff'),
        'arrow-scale': 1, 'z-index': 4, 'underlay-opacity': 0,
      },
    },
    {
      selector: 'node.is-related',
      style: {
        'background-color': token('--node-hover', token('--hover', '#313640')),
        'border-color': token('--border-strong', token('--control-line', '#596173')),
        'border-width': 1.5,
        opacity: 1, 'z-index': 3, 'underlay-opacity': 0,
      },
    },
    {
      selector: 'node.is-hover',
      style: {
        'background-color': token('--node-hover', token('--hover', '#313640')),
        'border-color': token('--border-strong', token('--control-line', '#596173')),
        'border-width': 1.5,
        opacity: 1, 'z-index': 4, 'underlay-opacity': 0,
      },
    },
    {
      selector: 'node.is-focused',
      style: {
        'background-color': token('--node-selected', token('--pressed', '#353b47')),
        'border-color': token('--accent', '#6ea8ff'),
        'border-width': 2,
        opacity: 1, 'z-index': 5, 'underlay-opacity': 0,
      },
    },
    { selector: 'node.is-filtered', style: { display: 'none' } },
    { selector: 'node.is-hidden-kind', style: { display: 'none' } },
    {
      selector: 'edge.is-hover',
      style: {
        width: 2.25, opacity: 1,
        'line-color': token('--accent', '#6ea8ff'),
        'target-arrow-color': token('--accent', '#6ea8ff'),
        'arrow-scale': 1, 'z-index': 4, 'underlay-opacity': 0,
      },
    },
    // Open blocks of the free view: a quiet frame around the files of the block.
    {
      selector: 'node.folder',
      style: {
        shape: 'round-rectangle', 'background-color': token('--hover'), 'background-opacity': .45,
        'border-width': 1, 'border-style': 'dashed', 'border-color': token('--control-line'), padding: 22, 'z-index': 0,
        label: 'data(label)', color: token('--ink'), 'font-size': 16, 'font-weight': 500, 'text-valign': 'top', 'text-halign': 'center',
        'text-margin-y': -8, 'text-wrap': 'none', 'min-zoomed-font-size': 5,
      },
    },
    // Closed blocks: the card is drawn over the canvas (see placeCards), the node only keeps its place and takes the pointer.
    {
      selector: 'node.block',
      style: {
        label: '', 'background-opacity': 0, 'border-width': 0, 'underlay-opacity': 0,
      },
    },
    // Imports between blocks are joined into one arrow: the more imports, the thicker it is.
    {
      selector: 'edge.bundle',
      style: {
        width: 'data(width)', opacity: .45, 'target-arrow-color': token('--control-line'), 'arrow-scale': .95, color: token('--ink'),
        'font-size': 12.5, 'font-weight': 500, 'text-background-color': token('--surface', '#18181b'), 'text-background-opacity': 1,
        'text-background-padding': 3, 'text-background-shape': 'round-rectangle',
      },
    },
    // Hidden until asked for: minor arrows between blocks and, in a large project, the arrows of single files to other blocks.
    { selector: 'edge.bundle.is-weak, edge.bundle.is-detail, edge.is-cross', style: { display: 'none' } },
    { selector: 'node.is-collapsed', style: { display: 'none' } },
    { selector: 'edge.bundle.is-muted', style: { opacity: .14 } },
    // Arrows of the block or file that is chosen or under the pointer are always visible and say how many imports they hold.
    {
      selector: 'edge.bundle.is-related, edge.bundle.is-peek, edge.bundle.is-picked, edge.bundle.is-hover',
      style: { display: 'element', opacity: 1, label: 'data(count)', 'line-color': token('--accent'), 'target-arrow-color': token('--accent'), 'z-index': 3 },
    },
    { selector: 'edge.is-cross.is-related, edge.is-cross.is-peek, edge.is-cross.is-picked, edge.is-cross.is-hover', style: { display: 'element' } },
    // "Схема": right-angle arrows.
    {
      selector: 'edge.scheme',
      style: {
        'curve-style': 'round-segments', 'segment-weights': 'data(segW)', 'segment-distances': 'data(segD)', 'edge-distances': 'node-position',
        'source-endpoint': 'data(srcEp)', 'target-endpoint': 'data(tgtEp)', 'segment-radii': 12, 'radius-type': 'arc-radius',
      },
    },
    { selector: 'edge.scheme.straight', style: { 'curve-style': 'straight' } },
    { selector: 'node.block', style: { 'border-width': 0, 'underlay-opacity': 0, 'background-opacity': 0 } },
  ];
}


// Which side of the line between two blocks the bends of Cytoscape are measured to.
const SEGMENT_SIDE = 1;

const base = (path) => path.split('/').at(-1);
const folder = (path) => path.split('/').slice(0, -1).join('/');
const files = (count) => `${count} ${plural(count, 'файл', 'файла', 'файлов')}`;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const shorten = (text, limit) => (text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text);
const lineText = (lines) => (lines.length === 1 ? `стр. ${lines[0]}` : `стр. ${lines.join(', ')}`);

// Panel with a plain-language description of the selected file and its links.
function createDetails(nodes, edges, roleOf, insightUrl, blockInsightUrl, edgeCodeUrl, arrowUrls, onSelect, onOpen, onClose, openPath) {
  const dock = element('div', 'graph-dock');
  dock.hidden = true;
  const resizer = element('div', 'graph-dock-resize');
  const panel = element('section', 'graph-details');
  panel.setAttribute('aria-label', 'Связи выбранного файла');
  dock.append(resizer, panel);
  const insights = new Map();
  let collapsed = false;
  let request;
  let renderId = 0;
  let edgeView = null;
  let wide = false; // the file description is spread over the whole graph area
  const symbols = new Map(nodes.map(({ path, symbols: list }) => [path, list ?? []]));
  const outgoing = new Map(nodes.map(({ path }) => [path, []]));
  const incoming = new Map(nodes.map(({ path }) => [path, []]));
  for (const edge of edges) {
    outgoing.get(edge.source)?.push(edge);
    incoming.get(edge.target)?.push(edge);
  }
  for (const list of [...outgoing.values(), ...incoming.values()]) {
    list.sort((a, b) => Math.min(...a.lines) - Math.min(...b.lines));
  }

  const fileButton = (path, current = false) => {
    const button = element('button', current ? 'graph-link is-current' : 'graph-link', base(path));
    button.type = 'button';
    button.title = path;
    if (current) button.disabled = true;
    else button.addEventListener('click', () => onSelect(path));
    return button;
  };

  function card(title, count, lead) {
    const block = element('div', 'graph-card');
    const head = element('h3');
    head.append(title);
    if (count !== undefined) head.append(element('span', 'graph-count', String(count)));
    block.append(head);
    if (lead) block.append(element('p', 'graph-lead', lead));
    return block;
  }

  function names(list) {
    const row = element('span', 'graph-chips');
    for (const name of list) row.append(element('code', 'graph-chip', name));
    return row;
  }

  function usesList(uses) {
    const list = element('ul', 'graph-uses');
    for (const use of uses) {
      const item = element('li');
      const who = use.owner === '<модуль>' ? element('span', 'graph-who', 'сам модуль') : element('code', 'graph-who', `${use.owner}()`);
      item.append(who, element('span', 'graph-verb', ' использует '), element('code', 'graph-what', use.name), element('span', 'graph-line', ` · стр. ${use.line}`));
      list.append(item);
    }
    return list;
  }

  function edgeCard(edge, other, verb) {
    const row = element('div', 'graph-edge');
    const title = element('p', 'graph-edge-title');
    title.append(fileButton(other), element('span', 'graph-verb', `${verb} `), names(edge.names), element('span', 'graph-line', ` · ${lineText(edge.lines)}`));
    row.append(title);
    if (edge.uses.length) row.append(usesList(edge.uses));
    return row;
  }

  // The AI describes a file or a block: the card says who wrote it, waits for the answer and offers to ask again.
  function aiCard(key, url, waiting, title, warning, fill) {
    const block = element('div', 'graph-card graph-insight');
    const id = renderId;

    function show(result) {
      block.replaceChildren();
      block.classList.remove('is-compact');
      if (!result.available) {
        block.hidden = !result.reason;
        block.classList.add('is-compact');
        block.append(element('span', 'graph-ai-off', shorten(result.reason, 150)));
        return;
      }
      const head = element('h3', '', title);
      const badge = element('span', 'graph-ai-badge', 'описание от ИИ');
      badge.title = warning;
      badge.tabIndex = 0;
      badge.setAttribute('aria-label', `описание от ИИ. ${warning}`);
      head.append(badge);
      block.append(head);
      fill(block, result.insight);
    }

    function fail(message) {
      block.classList.add('is-compact');
      const line = element('span', 'graph-ai-off', `Описание от ИИ не получено: ${shorten(message, 110)}`);
      line.title = message;
      block.replaceChildren(line);
      const retry = element('button', 'graph-link', 'Повторить');
      retry.type = 'button';
      retry.addEventListener('click', load);
      block.append(retry);
    }

    function load() {
      if (insights.has(key)) { show(insights.get(key)); return; }
      request?.abort();
      request = new AbortController();
      const { signal } = request;
      block.classList.add('is-compact');
      block.replaceChildren(element('span', 'graph-ai-off graph-loading', waiting));
      block.setAttribute('role', 'status');
      fetch(url, { signal, headers: { Accept: 'application/json' } })
        .then(async (response) => {
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `ошибка ${response.status}`);
          return data;
        })
        .then((data) => {
          insights.set(key, data);
          if (id === renderId) show(data);
        })
        .catch((error) => { if (!signal.aborted && id === renderId) fail(error.message); });
    }

    if (url) load(); else block.hidden = true;
    return block;
  }

  function insightCard(path, symbolItems, subtitle) {
    return aiCard(
      path, insightUrl && `${insightUrl}&path=${encodeURIComponent(path)}`, 'ИИ читает файл и готовит описание…', 'Что это за файл',
      'ИИ читал только код этого файла и его связи, поэтому возможны неточности.',
      (block, insight) => {
        const title = element('p', 'graph-ai-name');
        title.append(element('strong', '', insight.title), element('span', 'graph-ai-kind', insight.kind));
        block.append(title, element('p', '', insight.purpose));
        if (insight.flow) block.append(element('p', 'graph-lead', insight.flow));
        subtitle.textContent = insight.title;
        for (const part of insight.parts) {
          const item = symbolItems.get(part.name);
          if (item) item.append(element('span', 'graph-ai-summary', part.summary));
        }
      },
    );
  }

  // Only blocks named by the AI can be described: the server knows their files by that name.
  function blockInsightCard({ key, title }) {
    const known = key.startsWith('ai:') && blockInsightUrl;
    return aiCard(
      `block:${title}`, known ? `${blockInsightUrl}&name=${encodeURIComponent(title)}` : '', 'ИИ читает файлы блока и готовит описание…', 'Что это за блок',
      'ИИ читал названия, первые строки описаний и связи файлов блока, а не весь код, поэтому возможны неточности.',
      (block, insight) => {
        block.append(element('p', '', insight.purpose));
        if (insight.tasks.length) {
          const list = element('ul', 'graph-ai-tasks');
          for (const task of insight.tasks) {
            const item = element('li');
            item.append(element('strong', '', task.title), element('span', '', task.summary));
            list.append(item);
          }
          block.append(list);
        }
        if (insight.flow) block.append(element('p', 'graph-lead', insight.flow));
        if (insight.start) block.append(element('p', 'graph-lead', insight.start));
      },
    );
  }

  // What an arrow means, between two files or two blocks.
  function arrowCard(key, url, warning) {
    return aiCard(key, url, 'ИИ разбирает связь и готовит объяснение…', 'Зачем эта связь', warning, (block, insight) => {
      block.append(element('p', '', insight.purpose));
      if (insight.items.length) {
        const list = element('ul', 'graph-ai-tasks');
        for (const item of insight.items) {
          const row = element('li');
          row.append(element('strong', '', item.title), element('span', '', item.summary));
          list.append(row);
        }
        block.append(list);
      }
      if (insight.change) block.append(element('p', 'graph-lead', insight.change));
    });
  }

  const pairUrl = (url, source, target) => (url ? `${url}&source=${encodeURIComponent(source)}&target=${encodeURIComponent(target)}` : '');

  function leaveEdge() {
    edgeView?.destroy();
    edgeView = null;
  }

  // One button for both kinds of description: the file card and the arrow card fill the graph area and shrink back.
  function collapseWide() {
    const button = dock.querySelector('.node-expand[aria-expanded="true"], .edge-expand[aria-expanded="true"]');
    if (button) { button.click(); return true; }
    return false;
  }

  function renderEdge(edge) {
    panel.replaceChildren();
    renderId += 1;
    request?.abort();
    leaveEdge();
    dock.classList.remove('is-expanded');
    dock.hidden = false;
    panel.hidden = collapsed;
    if (collapsed) return;
    edgeView = createEdgeView(edge, {
      edgeCodeUrl, onSelect, openPath,
      explanation: arrowCard(
        `edge:${edge.source}>${edge.target}`, pairUrl(arrowUrls.edge, edge.source, edge.target),
        'ИИ читал строки, где взятое используется, и начало его кода, а не файлы целиком, поэтому возможны неточности.',
      ),
      onClose: () => onClose(),
      setExpanded: (value) => dock.classList.toggle('is-expanded', value),
    });
    panel.append(edgeView.element);
    panel.scrollTop = 0;
  }

  function render(path) {
    panel.replaceChildren();
    renderId += 1;
    request?.abort();
    leaveEdge();
    if (!path) { wide = false; dock.classList.remove('is-expanded'); dock.hidden = true; return; }
    dock.hidden = false;
    dock.classList.toggle('is-expanded', wide && !collapsed);
    panel.hidden = collapsed;
    if (collapsed) return;
    const role = roleOf(path);
    const out = outgoing.get(path);
    const inn = incoming.get(path);
    const defined = symbols.get(path) ?? [];

    const head = element('header', 'graph-details-head');
    const titles = element('div', 'graph-details-title');
    const name = element('h2', '', base(path));
    name.append(element('span', `graph-role role-${role}`, ROLES[role].title));
    const subtitle = element('p', 'graph-ai-title');
    titles.append(name, subtitle, element('p', 'graph-path', folder(path) || 'корень проекта'));
    const actions = element('div', 'graph-details-actions');
    const open = element('button', 'command', 'Открыть код');
    open.type = 'button';
    open.addEventListener('click', onOpen);
    const close = element('button', 'command', 'Закрыть');
    close.type = 'button';
    close.addEventListener('click', onClose);
    const expand = element('button', 'command node-expand', wide ? 'Свернуть' : 'Развернуть');
    expand.type = 'button';
    expand.title = 'Показать описание на всю область графа';
    expand.setAttribute('aria-expanded', String(wide));
    expand.addEventListener('click', () => {
      wide = !wide;
      dock.classList.toggle('is-expanded', wide);
      expand.textContent = wide ? 'Свернуть' : 'Развернуть';
      expand.setAttribute('aria-expanded', String(wide));
      panel.scrollTop = 0;
    });
    actions.append(open, expand, close);
    head.append(titles, actions);

    const summary = element('p', 'graph-summary');
    const parts = [];
    parts.push(defined.length ? `определяет ${defined.length} ${plural(defined.length, 'функцию или класс', 'функции или класса', 'функций и классов')}` : 'своих функций и классов не определяет');
    parts.push(out.length ? `использует ${files(out.length)}` : 'не использует другие файлы проекта');
    parts.push(inn.length ? `нужен ${inn.length} ${plural(inn.length, 'файлу', 'файлам', 'файлам')}` : 'другие файлы его не импортируют');
    summary.textContent = `${ROLES[role].hint} Он ${parts.join(', ')}.`;

    const symbolItems = new Map();
    const defines = card('Что внутри', defined.length, defined.length ? '' : 'Только код верхнего уровня, без функций и классов.');
    if (defined.length) {
      const list = element('ul', 'graph-symbols');
      for (const symbol of defined) {
        const item = element('li');
        symbolItems.set(symbol.name, item);
        item.append(
          element('span', `graph-kind kind-${symbol.kind}`, symbol.kind === 'class' ? 'класс' : 'функция'),
          element('code', 'graph-what', symbol.kind === 'class' ? symbol.name : `${symbol.name}()`),
          element('span', 'graph-line', ` · стр. ${symbol.line}`),
        );
        if (symbol.doc) item.append(element('span', 'graph-doc', symbol.doc));
        list.append(item);
      }
      defines.append(list);
    }

    const takes = card('Что берёт у других', out.length, out.length ? 'Файлы, к которым обращается этот файл — в порядке импортов.' : 'Ничего: файл самодостаточен.');
    for (const edge of out) takes.append(edgeCard(edge, edge.target, ': нужны'));

    const gives = card('Кто им пользуется', inn.length, inn.length ? 'Файлы, которые импортируют этот.' : 'Его никто не импортирует: это точка входа, тест или неиспользуемый файл.');
    for (const edge of inn) gives.append(edgeCard(edge, edge.source, ': берёт'));

    const order = loadOrder(path, edges);
    const sequence = card('Порядок загрузки', undefined,
      order.length > 1 ? 'Python подключает файлы слева направо: сначала то, от чего зависят следующие.' : 'Файл не зависит от других файлов проекта, поэтому загружается сам по себе.');
    if (order.length > 1) {
      const chain = element('ol', 'graph-chain');
      for (const item of order) {
        const entry = element('li');
        entry.append(fileButton(item, item === path));
        chain.append(entry);
      }
      sequence.append(chain);
    }
    const reach = impactOf(path, edges);
    const touchedTests = reach.filter((item) => roleOf(item) === 'test');
    const touchedFiles = reach.length - touchedTests.length;
    const impact = card('Если изменить этот файл', undefined, reach.length
      ? `Может затронуть ${files(touchedFiles)}${touchedTests.length ? ` и ${touchedTests.length} ${plural(touchedTests.length, 'тест', 'теста', 'тестов')}` : ''}: они импортируют его напрямую или через другие файлы.`
      : 'Ничто в проекте от этого файла не зависит, поэтому изменение никого не заденет.');
    impact.classList.add('graph-impact');
    if (reach.length) {
      const chain = element('ul', 'graph-chain graph-impact-list');
      for (const item of reach.slice(0, 12)) {
        const entry = element('li');
        entry.append(fileButton(item));
        chain.append(entry);
      }
      if (reach.length > 12) chain.append(element('li', 'graph-line', `и ещё ${reach.length - 12}`));
      impact.append(chain);
    }
    panel.append(head, summary, insightCard(path, symbolItems, subtitle), impact, defines, takes, gives, sequence);
    panel.scrollTop = 0;
  }

  // Head, frame and visibility shared by the descriptions of a block and of a joined arrow.
  function opened(title, path, actions) {
    panel.replaceChildren();
    renderId += 1;
    request?.abort();
    leaveEdge();
    wide = false;
    dock.classList.remove('is-expanded');
    dock.hidden = false;
    panel.hidden = collapsed;
    if (collapsed) return false;
    const head = element('header', 'graph-details-head');
    const titles = element('div', 'graph-details-title');
    titles.append(element('h2', '', title), element('p', 'graph-path', path));
    const row = element('div', 'graph-details-actions');
    for (const [label, run] of [...actions, ['Закрыть', onClose]]) {
      const button = element('button', 'command', label);
      button.type = 'button';
      button.addEventListener('click', run);
      row.append(button);
    }
    head.append(titles, row);
    panel.append(head);
    panel.scrollTop = 0;
    return true;
  }

  function actionLink(label, run) {
    const button = element('button', 'graph-link', label);
    button.type = 'button';
    button.addEventListener('click', run);
    return button;
  }

  const importCount = (count) => `${count} ${plural(count, 'импорт', 'импорта', 'импортов')}`;

  function renderBlock({ block, isOpen, uses, usedBy, nameOf, onToggle, onBlock, onBundle }) {
    if (!opened(block.title, `блок проекта · ${files(block.paths.length)}`, [[isOpen ? 'Свернуть блок' : 'Раскрыть блок', onToggle]])) return;
    if (block.description) panel.append(element('p', 'graph-summary', block.description));
    panel.append(blockInsightCard(block));
    const inside = card('Файлы блока', block.paths.length, 'Сверху те, с которых удобно начать.');
    const list = element('ul', 'graph-block-files');
    for (const path of block.paths) {
      const item = element('li');
      item.append(fileButton(path), element('span', 'graph-line', nameOf(path)));
      list.append(item);
    }
    inside.append(list);
    const linked = (title, lead, empty, links) => {
      const box = card(title, links.length, links.length ? lead : empty);
      const rows = element('ul', 'graph-block-links');
      for (const { other, count, link } of links) {
        const item = element('li');
        item.append(actionLink(other.title, () => onBlock(other.key)), actionLink(importCount(count), () => onBundle(link)));
        rows.append(item);
      }
      box.append(rows);
      return box;
    };
    panel.append(
      inside,
      linked('Опирается на блоки', 'Отсюда берут код.', 'Ни на кого не опирается: это фундамент или отдельная часть.', uses),
      linked('Кто опирается на этот блок', 'Изменения здесь могут их задеть.', 'Другие блоки его не импортируют.', usedBy),
    );
  }

  function renderBundle({ title, from, to, imports, onEdge }) {
    if (!opened(title, `${importCount(imports.length)} между блоками`, [])) return;
    // Only blocks named by the AI are known to the server.
    const named = from.startsWith('ai:') && to.startsWith('ai:');
    panel.append(arrowCard(
      `link:${from}>${to}`, named ? pairUrl(arrowUrls.link, from.slice(3), to.slice(3)) : '',
      'ИИ читал описания блоков и список импортов между ними, а не весь код, поэтому возможны неточности.',
    ));
    const box = card('Какими файлами связаны', imports.length, 'Нажмите «Код», чтобы увидеть строки обоих файлов.');
    box.classList.add('graph-bundle');
    for (const edge of imports) {
      const row = element('div', 'graph-edge');
      const line = element('p', 'graph-edge-title');
      line.append(
        fileButton(edge.source), element('span', 'graph-verb', ' берёт у '), fileButton(edge.target),
        element('span', 'graph-verb', ' '), names(edge.names), element('span', 'graph-verb', ' · '), actionLink('Код', () => onEdge(edge)),
      );
      row.append(line);
      box.append(row);
    }
    panel.append(box);
  }

  return { panel: dock, resizer, render, renderEdge, renderBlock, renderBundle, collapseWide, setCollapsed: (value) => { collapsed = value; } };
}

function createKey(roles) {
  const key = element('ul', 'graph-key');
  for (const role of roles) {
    const item = element('li', 'graph-key-item');
    const name = element('span', 'graph-key-name');
    name.append(element('i', `graph-swatch role-${role}`), ROLES[role].title);
    item.append(name, element('span', 'graph-key-hint', ROLES[role].hint));
    key.append(item);
  }
  return key;
}

export function renderImportGraph(view, { nodes, edges, insight_url: insightUrl, block_insight_url: blockInsightUrl = '', edge_code_url: edgeCodeUrl = '', edge_insight_url: edgeInsightUrl = '', link_insight_url: linkInsightUrl = '', overview_url: overviewUrl = '', overview: savedOverview = null }, openFile, options = {}) {
  const { managed = false, onStateChange = null, onSelectPath = null } = options;
  const canvas = view.querySelector('.graph-canvas');
  const controls = view.querySelector('.graph-controls');
  const picker = controls?.elements?.file ?? null;
  const query = controls?.elements?.['graph-query'] ?? null;
  const layoutButtons = controls ? [...controls.querySelectorAll('[data-layout]')] : [];
  // A large project opens as the map of blocks: hundreds of files with all their arrows cannot be read.
  let layoutMode = nodes.length > LARGE_PROJECT ? 'free' : 'scheme'; // what the buttons ask for: 'scheme' or 'free'
  let activeMode = null; // what is drawn now; nothing until the first view is shown
  const open = controls?.querySelector('button[type="submit"]') ?? null;
  const fitButton = view.querySelector('.graph-fit');
  const zoomIn = view.querySelector('.graph-zoom-in');
  const zoomOut = view.querySelector('.graph-zoom-out');
  const resetButton = view.querySelector('.graph-reset');
  const status = view.querySelector('.graph-selection-status');
  const listeners = new AbortController();
  const { signal } = listeners;
  let filterText = '';
  let showDescriptions = true;
  let showTests = true;
  let showConfigs = true;
  const currentFilter = () => (query ? query.value : filterText).trim().toLowerCase();
  const paths = nodes.map(({ path }) => path);
  const layers = dependencyLayers(paths, edges);
  // Wrap wide layers into compact rows of at most 4 nodes so the initial graph reads clearly at desktop widths.
  const layerPositions = new Map();
  const MAX_PER_ROW = 4;
  let cursorY = 0;
  layers.forEach((layer) => {
    const subRows = Math.ceil(layer.length / MAX_PER_ROW);
    for (let sub = 0; sub < subRows; sub += 1) {
      const slice = layer.slice(sub * MAX_PER_ROW, (sub + 1) * MAX_PER_ROW);
      slice.forEach((path, col) => {
        layerPositions.set(path, { x: (col - (slice.length - 1) / 2) * 232, y: cursorY });
      });
      cursorY += sub < subRows - 1 ? 82 : 106;
    }
  });
  const importers = new Map(paths.map((path) => [path, new Set()]));
  for (const { source, target } of edges) importers.get(target).add(source);
  const importCount = new Map(paths.map((path) => [path, new Set()]));
  for (const { source, target } of edges) importCount.get(source).add(target);
  // The name of the file is a first guess; the AI later judges the role by the code itself.
  const roles = new Map(paths.map((path) => [path, fileRole(path, importers.get(path).size, importCount.get(path).size)]));
  const roleOf = (path) => roles.get(path);
  const names = new Map(); // short names of the blocks, given by the AI
  const groupOfPath = new Map(); // path -> `ai:<group name>`, given by the AI; files without it are grouped by folder
  const groupLabel = (key) => (key.startsWith('ai:') ? key.slice(3) : folderLabel(key));
  const groupKey = (path) => groupOfPath.get(path) ?? folder(path);
  const groupAbout = new Map(); // `ai:<group name>` -> one sentence of the AI about the block
  const blocksButton = controls?.querySelector('.graph-blocks') ?? null;
  let selectedPath = '';
  let selectedEdge = null;
  let selectedBlock = ''; // key of the block whose description is shown
  let selectedBundle = null; // joined arrow whose imports are listed
  const details = createDetails(
    nodes, edges, roleOf, insightUrl, blockInsightUrl, edgeCodeUrl, { edge: edgeInsightUrl, link: linkInsightUrl }, (path) => selectPath(path),
    () => { if (selectedPath) openFile(graph.getElementById(selectedPath).data('url')); }, () => selectPath(''),
    (path) => openFile(graph.getElementById(path).data('url')),
  );
  view.append(details.panel);
  // The description of the selected file lives under the graph or, by the person's choice, in the right panel.
  const placeDock = () => {
    const slot = document.getElementById('inspector-slot');
    const inPanel = getPlace() === 'right' && Boolean(slot);
    if (inPanel) { if (details.panel.parentElement !== slot) slot.prepend(details.panel); }
    else if (details.panel.parentElement !== view) view.append(details.panel);
    details.panel.classList.toggle('is-in-panel', inPanel);
    return inPanel;
  };
  const splitter = mountSplitter(details.resizer, {
    axis: 'y', sign: -1, label: 'Высота панели с описанием файла', storageKey: 'codemap.graph-details-height',
    minimum: () => 96,
    maximum: () => Math.max(96, view.clientHeight - 240),
    current: () => details.panel.getBoundingClientRect().height,
    fallback: () => Math.round(view.clientHeight * .4),
    strip: 14,
    apply: (size) => (size === null ? view.style.removeProperty('--details-height') : view.style.setProperty('--details-height', `${size}px`)),
    onChange: (folded) => {
      details.setCollapsed(folded);
      describe();
    },
    // The graph keeps its drawing size while the frame changes, otherwise it is cleared on every frame.
    onDragStart: () => {
      const { width, height } = canvas.getBoundingClientRect();
      if (width && height) {
        view.style.setProperty('--graph-drag-width', `${width}px`);
        view.style.setProperty('--graph-drag-height', `${height}px`);
      }
    },
    onDragEnd: () => {
      view.style.removeProperty('--graph-drag-width');
      view.style.removeProperty('--graph-drag-height');
    },
  });
  // The key of colours lists only the roles that are present, and is drawn again when the AI changes them.
  let key = null;
  const renderKey = () => {
    key?.remove();
    key = createKey(Object.keys(ROLES).filter((role) => [...roles.values()].includes(role)));
    view.querySelector('.graph-key-slot')?.replaceChildren(key);
  };
  renderKey();
  // Numbers say where to start reading; they stand in the same places in "Схема" and in "Свободно".
  let order = readingOrder(paths, edges);
  let numbers = layoutNumbers(order, layers);
  const orderButton = view.querySelector('.graph-order');
  let showNumbers = (managed || Boolean(orderButton)) && order.length > 1;
  const syncOrderButton = () => {
    if (!orderButton) return;
    orderButton.hidden = order.length < 2;
    orderButton.setAttribute('aria-pressed', String(showNumbers));
  };
  syncOrderButton();
  // The first line is the file, the second is what it does: the name given by the AI, or the role while there is none.
  const nodeLabel = (path) => `${shorten(base(path), 21)}\n${shorten(names.get(path) ?? ROLES[roleOf(path)].short, 21)}`;
  const weight = ({ path, rank }) => rank ?? importers.get(path).size;
  const weights = nodes.map(weight);
  const minWeight = Math.min(...weights);
  const maxWeight = Math.max(...weights);

  const graph = cytoscape({
    container: canvas,
    elements: {
      nodes: nodes.map((node) => {
        const { path, file_url } = node;
        const importance = maxWeight > minWeight ? Math.sqrt((weight(node) - minWeight) / (maxWeight - minWeight)) : 0;
        return {
          classes: `role-${roleOf(path)}`,
          data: {
            id: path, url: file_url, label: nodeLabel(path),
            width: 192 + Math.round(importance * 16) * 2,
            height: 56 + Math.round(importance * 4) * 2,
            cardFace: '',
          },
          position: positionOf(layerPositions, path),
        };
      }),
      edges: edges.map(({ source, target }, index) => ({ data: { id: `import-${index}`, source, target, index } })),
    },
    layout: { name: 'preset', fit: false },
    minZoom: .005,
    maxZoom: 2.5,
    pixelRatio: 'auto',
    autounselectify: true,
    style: graphStyle(canvas),
  });

  // Square layout bounds reserve label width when CoSE packs disconnected components.
  graph.batch(() => graph.nodes().forEach((node) => node.style('height', node.data('height'))));
  let renderedScale = 1;
  let zoomRefreshTimer = 0;
  let panSnapTimer = 0;
  const quantizeScale = (zoomLevel = graph.zoom()) => {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    return Math.round(Math.max(0.5, Math.min(4, dpr * zoomLevel)) * 50) / 50;
  };
  const snapPan = () => {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const pan = graph.pan();
    const sx = Math.round(pan.x * dpr) / dpr;
    const sy = Math.round(pan.y * dpr) / dpr;
    if (Math.abs(sx - pan.x) > 0.001 || Math.abs(sy - pan.y) > 0.001) {
      graph.pan({ x: sx, y: sy });
    }
  };
  const schedulePanSnap = () => {
    if (panSnapTimer) clearTimeout(panSnapTimer);
    panSnapTimer = setTimeout(() => {
      panSnapTimer = 0;
      snapPan();
    }, 90);
  };
  const recolor = () => { graph.style(graphStyle(canvas)).update(); decorate(); };
  const themeObserver = new MutationObserver(recolor);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-palette'] });
  const workspaceEl = view.closest('.workspace');
  if (workspaceEl) themeObserver.observe(workspaceEl, { attributes: true, attributeFilter: ['data-graph-theme'] });
  matchMedia('(prefers-contrast: more)').addEventListener('change', recolor, { signal });
  let matches = new Set(paths);
  const fileNodes = () => graph.nodes().not('.folder, .block');
  const fileEdges = () => graph.edges().not('.bundle');
  const pruneCardCache = (keepUris) => {
    const cache = graph.renderer?.()?.imageCache;
    if (!cache) return;
    for (const uri of Object.keys(cache)) {
      if (uri.startsWith('data:image/svg+xml') && !keepUris.has(uri)) delete cache[uri];
    }
  };
  const useDomFaces = nodes.length <= 120;
  // Labels, integrated reading index and role dot: native DOM overlay for <=120 nodes (zero Canvas2D blur at any zoom/DPR),
  // falling back to HiDPI SVG overlay for very large graphs.
  const decorate = (targetScale = quantizeScale()) => {
    renderedScale = targetScale;
    const tokens = getComputedStyle(canvas);
    const token = (name, fallback) => tokens.getPropertyValue(name).trim() || fallback;
    const ink = token('--ink', '#ededf0');
    const muted = token('--muted', '#a1a1aa');
    const fontMono = "Consolas, 'SF Mono', ui-monospace, monospace";
    const fontSans = "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif";
    const keepUris = new Set();
    graph.batch(() => fileNodes().forEach((node) => {
      const id = node.id();
      const role = roleOf(id);
      const number = showNumbers ? (numbers.get(id) ?? 0) : 0;
      node.data('label', nodeLabel(id));
      node.data('faceMeta', {
        filename: base(id),
        subtitle: showDescriptions ? (names.get(id) ?? ROLES[role].short) : '',
        role,
        number,
      });
      if (useDomFaces) {
        node.data('cardFace', '');
        node.removeClass('has-card');
        node.removeClass('has-badge');
      } else {
        const cardFace = nodeCardImage({
          width: node.data('width'),
          height: node.data('height'),
          filename: base(id),
          subtitle: names.get(id) ?? ROLES[role].short,
          roleColor: token(`--role-${role}`, token('--accent', '#6ea8ff')),
          ink,
          muted,
          number,
          fontMono,
          fontSans,
          pixelScale: renderedScale,
          showSubtitle: showDescriptions,
        });
        keepUris.add(cardFace);
        node.data('cardFace', cardFace);
        node.addClass('has-card');
        node.removeClass('has-badge');
      }
    }));
    pruneCardCache(keepUris);
    fileNodes().updateStyle();
    drawCards();
    placeFileFaces();
    graph.forceRender();
  };
  const refreshCardResolution = (immediate = false) => {
    if (zoomRefreshTimer) {
      clearTimeout(zoomRefreshTimer);
      zoomRefreshTimer = 0;
    }
    const run = () => {
      const next = quantizeScale();
      if (Math.abs(next - renderedScale) >= 0.015) decorate(next);
      snapPan();
    };
    if (immediate) run();
    else zoomRefreshTimer = setTimeout(() => { zoomRefreshTimer = 0; run(); }, 110);
  };
  // "Схема" remembers where the person put the blocks. The map of blocks is computed from what is open,
  // so there only the shifts made by hand are remembered: of a whole block and of a file inside it.
  let schemeMoved = null;
  const blockShift = new Map();
  const fileShift = new Map();
  const shifted = (at, ...shifts) => shifts.reduce((point, shift) => ({ x: point.x + (shift?.x ?? 0), y: point.y + (shift?.y ?? 0) }), at);
  const rememberScheme = () => { schemeMoved = new Map(fileNodes().map((node) => [node.id(), { ...node.position() }])); };
  let held = false; // the blocks were left standing where they were when one of them was opened or closed
  const pushes = new Map(); // opened block -> how far each other block stepped aside for it
  const isMoved = () => {
    if (activeMode === 'free') return held || blockShift.size > 0 || fileShift.size > 0;
    return fileNodes().some((node) => {
      const at = node.position();
      const start = layerPositions.get(node.id());
      return Math.abs(at.x - start.x) > .5 || Math.abs(at.y - start.y) > .5;
    });
  };
  const syncReset = () => { if (resetButton) resetButton.disabled = !isMoved(); emitState(); };

  // ---- Blocks of the project: groups of the AI (folders while it has not answered or is not available) --------------
  let blockCache = null;
  const blocks = () => {
    if (blockCache) return blockCache;
    const list = buildBlocks(paths, edges, { groupOf: groupKey, labelOf: groupLabel, descriptionOf: (key) => groupAbout.get(key) ?? '', roleOf, numbers });
    blockCache = { list, byKey: new Map(list.map((block) => [block.key, block])), links: blockLinks(edges, groupKey) };
    return blockCache;
  };
  // Blocks the person opened, and one that is open only because a file in it is chosen.
  let openedKeys = null;
  let peekKey = null;
  const openKeys = () => {
    // A small project starts with everything open, a large one with everything closed.
    openedKeys ??= new Set(nodes.length > LARGE_PROJECT ? [] : blocks().list.map((block) => block.key));
    const keys = new Set(openedKeys);
    if (peekKey !== null) keys.add(peekKey);
    return keys;
  };
  const hasBlocks = () => blocks().list.length > 1;
  // In a large project only whole blocks are joined by arrows; a small one can afford every arrow of every open file.
  const compact = nodes.length > LARGE_PROJECT;
  const allOpen = () => openKeys().size === blocks().list.length;

  function syncBlocksButton() {
    if (!blocksButton) return;
    blocksButton.hidden = activeMode !== 'free' || !hasBlocks();
    if (!blocksButton.hidden) blocksButton.textContent = allOpen() ? 'Свернуть всё' : 'Развернуть всё';
  }

  function drawCards() {
    const cards = graph.nodes('.block');
    if (cards.empty()) return;
    const tokens = getComputedStyle(canvas);
    const token = (name, fallback) => tokens.getPropertyValue(name).trim() || fallback;
    const searching = Boolean(currentFilter());
    cards.forEach((node) => {
      const block = blocks().byKey.get(node.data('key'));
      node.data('card', blockCard(block, {
        colors: {
          surface: token('--surface', '#fff'), ink: token('--ink', '#222'), muted: token('--muted', '#666'),
          accent: token(`--role-${block.role}`, token('--accent', '#666')), line: token('--line', '#ccc'),
        },
        number: showNumbers ? block.number : 0,
        found: searching ? block.paths.filter((path) => matches.has(path)).length : null,
      }));
    });
  }

  // Takes the map apart, so only the files and the imports are left.
  function removeBlocks() {
    graph.remove('.block, .bundle');
    fileNodes().removeClass('is-collapsed');
    fileEdges().removeClass('is-cross');
    const folders = graph.nodes('.folder');
    if (folders.empty()) return;
    fileNodes().move({ parent: null });
    graph.remove(folders);
  }

  // Draws the map for what is open now: frames with files, cards for closed blocks and joined arrows between them.
  function drawBlocks() {
    held = false;
    pushes.clear(); // the blocks are laid out anew, so there is nothing to step back from
    hover(null); // what was under the pointer is redrawn, and nothing may stay faded because of it
    graph.batch(() => {
      removeBlocks();
      const { list, byKey, links } = blocks();
      if (!hasBlocks()) { // nothing to split: one tidy grid of files
        const grid = blockFiles(list[0]);
        fileNodes().positions((node) => shifted(positionOf(grid, node.id()), fileShift.get(node.id())));
        return;
      }
      const open = openKeys();
      const { centres, files: places } = layoutBlocks(list, links, open);
      for (const block of list) {
        if (open.has(block.key)) {
          graph.add({ group: 'nodes', classes: 'folder', data: { id: `folder:${block.key}`, key: block.key, label: `${block.title} · ${files(block.paths.length)}` } });
          for (const path of block.paths) {
            graph.getElementById(path).move({ parent: `folder:${block.key}` });
            graph.getElementById(path).position(shifted(places.get(path), blockShift.get(block.key), fileShift.get(path)));
          }
        } else {
          for (const path of block.paths) graph.getElementById(path).addClass('is-collapsed');
          graph.add({
            group: 'nodes', classes: 'block', data: { id: blockId(block.key), key: block.key, width: CARD.w, height: CARD.h, card: '' },
            position: shifted(centres.get(block.key), blockShift.get(block.key)),
          });
        }
      }
      const join = (classes, id, source, target, { from, to, count }) => graph.add({
        group: 'edges', classes, data: { id, source, target, from, to, count, width: Math.min(6, 1.5 + Math.log2(count)) },
      });
      const strong = strongLinks(links, (key) => byKey.get(key).testsOnly);
      const whole = (key) => (open.has(key) ? `folder:${key}` : blockId(key));
      for (const link of links) {
        const { from, to } = link;
        // Two open blocks of a small project are joined by the real arrows of their files.
        if (!compact && (open.has(from) || open.has(to))) continue;
        join(`bundle link${strong.has(link.id) ? '' : ' is-weak'}`, `link:${link.id}`, whole(from), whole(to), link);
      }
      for (const bundle of bundleEdges(edges, groupKey, open)) {
        if (!open.has(bundle.from) && !open.has(bundle.to)) continue; // the arrow of the two blocks says it already
        join(compact ? 'bundle is-detail' : 'bundle', `bundle:${bundle.id}`, bundle.source, bundle.target, bundle);
      }
      fileEdges().forEach((edge) => { edge.toggleClass('is-cross', compact && groupKey(edge.data('source')) !== groupKey(edge.data('target'))); });
    });
    decorate();
    syncBlocksButton();
  }

  const visible = () => canvas.clientWidth > 0 && canvas.clientHeight > 0;
  function fit() {
    if (!visible()) return;
    graph.resize();
    const shown = graph.elements(':visible');
    if (shown.empty()) return;
    const top = controls ? Math.max(0, controls.getBoundingClientRect().bottom - canvas.getBoundingClientRect().top) : 0;
    const box = shown.boundingBox({ includeLabels: true, includeOverlays: false });
    if (!box.w || !box.h) return;
    const padX = 28;
    const padY = 24;
    const availW = Math.max(120, canvas.clientWidth - padX * 2);
    const availH = Math.max(120, canvas.clientHeight - top - padY * 2);
    const fitZoom = Math.min(1, availW / box.w, availH / box.h);
    const minReadable = shown.nodes().length <= 40 ? 0.62 : graph.minZoom();
    const level = Math.max(graph.minZoom(), Math.min(graph.maxZoom(), Math.min(1, Math.max(minReadable, fitZoom))));
    graph.zoom(level);
    const fitsHeight = box.h * level <= availH;
    graph.pan({
      x: canvas.clientWidth / 2 - ((box.x1 + box.x2) / 2) * level,
      y: fitsHeight ? top + padY + (availH - box.h * level) / 2 - box.y1 * level : top + padY - box.y1 * level,
    });
    snapPan();
    refreshCardResolution(true);
    emitState();
  }

  function centerSelection() {
    if (!selectedPath || !visible()) return;
    graph.resize();
    graph.zoom(Math.max(graph.zoom(), .85));
    graph.center(graph.getElementById(selectedPath));
    // The panel with details covers the bottom of the graph: keep the file in the visible part above it.
    const covered = Math.max(0, canvas.getBoundingClientRect().bottom - details.panel.getBoundingClientRect().top);
    if (!details.panel.hidden && details.panel.parentElement === view && covered > 0) graph.panBy({ x: 0, y: -Math.min(covered, canvas.clientHeight * .6) / 2 });
    snapPan();
    refreshCardResolution(true);
    emitState();
  }

  function populatePicker() {
    const search = currentFilter();
    matches = new Set(paths.filter((path) => path.toLowerCase().includes(search)));
    if (!picker) return;
    const option = (path) => new Option(path, path);
    const choices = hasBlocks() ? blocks().list.map((block) => {
      const members = block.paths.filter((path) => matches.has(path));
      if (!members.length) return null;
      const group = document.createElement('optgroup');
      group.label = block.title;
      group.append(...members.map(option));
      return group;
    }).filter(Boolean) : [...matches].map(option);
    picker.replaceChildren(new Option('Выберите файл', ''), ...choices);
    picker.value = selectedPath;
    picker.disabled = !matches.size;
  }

  const isKindHidden = (path) => {
    const role = roleOf(path);
    return (!showTests && role === 'test') || (!showConfigs && role === 'config');
  };

  // Shows on the picture what is chosen now; called again after the map is redrawn.
  function highlight() {
    const filtering = Boolean(currentFilter());
    const dim = (keep) => graph.elements().not(keep).not('.folder').addClass('is-muted');
    graph.batch(() => {
      graph.elements().removeClass('is-focused is-related is-muted is-filtered is-picked is-hidden-kind');
      fileNodes().forEach((node) => {
        if (isKindHidden(node.id())) node.addClass('is-hidden-kind');
      });
      if (selectedEdge) {
        const arrow = fileEdges().filter((item) => item.data('index') === edges.indexOf(selectedEdge));
        dim(arrow.union(arrow.connectedNodes()));
        arrow.addClass('is-picked');
      } else if (selectedBundle) {
        const { from, to } = selectedBundle;
        const between = graph.edges('.bundle').filter((edge) => edge.data('from') === from && edge.data('to') === to);
        const arrows = between.filter('.link').nonempty() ? between.filter('.link') : between;
        if (arrows.nonempty()) {
          dim(arrows.union(arrows.connectedNodes()));
          arrows.addClass('is-picked');
        }
      } else if (selectedPath) {
        const node = graph.getElementById(selectedPath);
        const neighborhood = node.closedNeighborhood();
        dim(neighborhood);
        neighborhood.nodes().not(node).addClass('is-related');
        neighborhood.edges().addClass('is-related');
        node.addClass('is-focused');
      } else if (selectedBlock && activeMode === 'free' && hasBlocks()) {
        const card = graph.getElementById(blockId(selectedBlock));
        const frame = card.union(graph.getElementById(`folder:${selectedBlock}`));
        const inside = frame.children();
        // The arrows of the whole block; in a small project also the arrows of its files that leave it.
        const outer = frame.connectedEdges().union(compact ? graph.collection()
          : inside.connectedEdges().filter((edge) => !inside.contains(edge.source()) || !inside.contains(edge.target())));
        dim(frame.union(inside).union(inside.edgesWith(inside)).union(outer).union(outer.connectedNodes()));
        outer.addClass('is-related');
        card.addClass('is-focused');
      }
      if (filtering) {
        const neighborhood = selectedPath ? graph.getElementById(selectedPath).closedNeighborhood() : graph.collection();
        fileNodes().not(neighborhood).filter((candidate) => !matches.has(candidate.id())).addClass('is-filtered');
        graph.nodes('.block').not(neighborhood).forEach((node) => { node.toggleClass('is-muted', !blocks().byKey.get(node.data('key')).paths.some((path) => matches.has(path))); });
      }
      syncFolders();
    });
    placeCards();
  }

  function describeBlock(key) {
    const { byKey, links } = blocks();
    const block = byKey.get(key);
    const side = (mine, other) => links.filter((link) => link[mine] === key)
      .map((link) => ({ other: byKey.get(link[other]), count: link.count, link })).sort((a, b) => b.count - a.count);
    details.renderBlock({
      block, isOpen: openKeys().has(key), uses: side('from', 'to'), usedBy: side('to', 'from'),
      nameOf: (path) => names.get(path) ?? ROLES[roleOf(path)].short,
      onToggle: () => toggleBlock(key), onBlock: (other) => selectBlock(other, true), onBundle: selectBundle,
    });
  }

  function describe() {
    if (selectedEdge) details.renderEdge(selectedEdge);
    else if (selectedBundle) {
      const { from, to } = selectedBundle;
      details.renderBundle({
        title: `${groupLabel(from)} → ${groupLabel(to)}`,
        from,
        to,
        imports: edges.filter((edge) => groupKey(edge.source) === from && groupKey(edge.target) === to),
        onEdge: selectEdge,
      });
    } else if (selectedBlock) describeBlock(selectedBlock);
    else details.render(selectedPath);
  }

  // Forgets what was chosen, before something else is.
  function clearSelection() {
    selectedPath = '';
    selectedEdge = null;
    selectedBlock = '';
    selectedBundle = null;
    if (picker) picker.value = '';
    if (open) open.disabled = true;
  }

  // Opens the blocks of the given files. With `peek` the block is closed again as soon as another file is chosen.
  function showFiles(list, peek) {
    if (activeMode !== 'free' || !hasBlocks()) return false;
    const state = () => [...openKeys()].sort().join('\n');
    const before = state();
    if (peek) {
      const key = list.length ? groupKey(list[0]) : null;
      peekKey = key !== null && !openedKeys.has(key) ? key : null;
    } else for (const path of list) openedKeys.add(groupKey(path));
    if (state() === before) return false;
    drawBlocks();
    return true;
  }

  function selectEdge(edge) {
    clearSelection();
    selectedEdge = edge;
    showFiles([edge.source, edge.target], false);
    highlight();
    describe();
    if (getPlace() === 'right') revealInspector();
    status.textContent = `Связь: ${edge.source} → ${edge.target}`;
  }

  function selectBundle({ from, to }) {
    clearSelection();
    selectedBundle = { from, to };
    highlight();
    describe();
    if (getPlace() === 'right') revealInspector();
    status.textContent = `Связь блоков: ${groupLabel(from)} → ${groupLabel(to)}`;
  }

  // A double click only opens or closes the block: nothing is chosen, so the inspector does not cover the map.
  function flipBlock(key) {
    if (openKeys().has(key)) { foldBlock(key); return; }
    clearSelection();
    openInPlace(key);
    highlight();
    describe();
    status.textContent = `Блок «${groupLabel(key)}» раскрыт`;
  }

  // Brings a block into view without shrinking it until the names cannot be read.
  function focusBlock(key) {
    if (!visible()) return;
    graph.resize();
    const target = graph.getElementById(`folder:${key}`).union(graph.getElementById(blockId(key)));
    if (target.empty()) return;
    const box = target.boundingBox();
    const covered = !details.panel.hidden && details.panel.parentElement === view
      ? Math.max(0, canvas.getBoundingClientRect().bottom - details.panel.getBoundingClientRect().top) : 0;
    const height = Math.max(160, canvas.clientHeight - covered);
    const level = Math.max(.55, Math.min(1, (canvas.clientWidth - 48) / box.w, (height - 48) / box.h));
    graph.zoom(level);
    graph.pan({
      x: canvas.clientWidth / 2 - ((box.x1 + box.x2) / 2) * level,
      y: box.h * level + 48 <= height ? height / 2 - ((box.y1 + box.y2) / 2) * level : 24 - box.y1 * level,
    });
  }

  // A single click on a block of the map only describes it: the map stays exactly as it stood. A block is opened by a
  // double click or from the inspector; `bring` moves the camera to a block asked for from the inspector.
  function selectBlock(key, bring = false) {
    clearSelection();
    selectedBlock = key;
    if (peekKey === key) openedKeys.add(key); // the frame that is being described stays
    peekKey = null;
    highlight();
    describe();
    if (getPlace() === 'right') revealInspector();
    if (bring) focusBlock(key);
    status.textContent = `Блок «${groupLabel(key)}»`;
  }

  function toggleBlock(key) {
    const closing = openKeys().has(key);
    clearSelection();
    selectedBlock = key;
    if (closing) {
      const under = !details.panel.hidden && details.panel.parentElement === view;
      closeInPlace(key, under ? Math.max(0, canvas.getBoundingClientRect().bottom - details.panel.getBoundingClientRect().top) : 0);
    } else {
      openedKeys.add(key);
      drawBlocks();
    }
    highlight();
    describe();
    if (!closing) focusBlock(key);
    status.textContent = `Блок «${groupLabel(key)}» ${closing ? 'свёрнут' : 'раскрыт'}`;
  }

  function toggleAll() {
    const closing = allOpen();
    openedKeys = new Set(closing ? [] : blocks().list.map((block) => block.key));
    peekKey = null;
    clearSelection();
    drawBlocks();
    highlight();
    describe();
    fit();
    status.textContent = closing ? 'Все блоки свёрнуты' : 'Все блоки раскрыты';
  }

  const standing = () => ({
    cards: new Map(graph.nodes('.block').map((node) => [node.data('key'), { ...node.position() }])),
    places: new Map(fileNodes().filter((node) => !node.hasClass('is-collapsed')).map((node) => [node.id(), { ...node.position() }])),
  });

  // Puts the blocks back where `stood` has them, each moved by its own step.
  function stand(stood, stepOf) {
    graph.batch(() => {
      graph.nodes('.block').forEach((node) => {
        const at = stood.cards.get(node.data('key'));
        if (at) node.position(shifted(at, stepOf(node.data('key'))));
      });
      fileNodes().forEach((node) => {
        if (stood.places.has(node.id()) && !node.hasClass('is-collapsed')) node.position(shifted(stood.places.get(node.id()), stepOf(groupKey(node.id()))));
      });
    });
  }

  // Opening one block must not move the picture either: the camera is left alone, the frame grows down from where the top
  // of the card was, and only the blocks beside and below it step out of its way, by as much as it has grown.
  // closeInPlace takes those steps back.
  function openInPlace(key) {
    const stood = standing();
    const around = graph.nodes('.block, .folder').filter((node) => node.data('key') !== key)
      .map((node) => ({ key: node.data('key'), box: node.boundingBox({ includeLabels: false, includeOverlays: false }) }));
    const card = stood.cards.get(key);
    const before = new Map(pushes);
    openedKeys.add(key);
    drawBlocks();
    const frame = graph.getElementById(`folder:${key}`);
    if (!card || frame.empty()) return;
    const whole = frame.boundingBox({ includeOverlays: false }); // with its title
    const grown = { x: Math.max(0, (whole.w - CARD.w) / 2), y: Math.max(0, whole.h - CARD.h) };
    // A block steps aside only along the side on which it stood apart from the card.
    const step = (distance, apart, by) => (Math.abs(distance) >= apart ? Math.sign(distance) * by : 0);
    const steps = new Map(around.map(({ key: other, box }) => [other, {
      x: step((box.x1 + box.x2) / 2 - card.x, (CARD.w + box.w) / 2, grown.x),
      y: Math.max(0, step((box.y1 + box.y2) / 2 - card.y, (CARD.h + box.h) / 2, grown.y)), // the frame does not grow up
    }]));
    stand(stood, (other) => steps.get(other));
    const offset = { x: card.x - (whole.x1 + whole.x2) / 2, y: card.y - CARD.h / 2 - whole.y1 };
    frame.children().positions((node) => shifted(node.position(), offset));
    before.forEach((value, opened) => pushes.set(opened, value));
    pushes.set(key, steps);
    held = true;
    syncReset();
  }

  // Closing one block must not move the picture: the other blocks stay where they stand (those that stepped aside for it
  // step back), the card takes the place of the frame and the camera is left alone. `covered` is the height of the panel
  // that stays over the bottom of the graph.
  function closeInPlace(key, covered = 0) {
    const stood = standing();
    const steps = pushes.get(key);
    const before = new Map(pushes);
    before.delete(key);
    const frame = graph.getElementById(`folder:${key}`);
    let spot = null;
    if (frame.nonempty()) { // the middle of the part of the frame that is seen; one opened in place goes back whole
      const box = frame.boundingBox({ includeLabels: false });
      const seen = graph.extent();
      const middle = (from, to, first, last) => (Math.max(from, first) + Math.min(to, last)) / 2;
      spot = steps ? { x: (box.x1 + box.x2) / 2, y: frame.boundingBox({ includeOverlays: false }).y1 + CARD.h / 2 }
        : { x: middle(box.x1, box.x2, seen.x1, seen.x2), y: middle(box.y1, box.y2, seen.y1, seen.y2 - covered / graph.zoom()) };
    }
    openKeys();
    openedKeys.delete(key);
    if (peekKey === key) peekKey = null;
    drawBlocks();
    stand(stood, (other) => {
      const step = steps?.get(other);
      return step && { x: -step.x, y: -step.y };
    });
    if (spot) graph.getElementById(blockId(key)).position(spot);
    before.forEach((value, opened) => pushes.set(opened, value));
    held = true;
    syncReset();
  }

  // Closes one block from its frame: nothing is chosen afterwards, so nothing covers the map.
  function foldBlock(key) {
    clearSelection();
    closeInPlace(key);
    highlight();
    describe();
    status.textContent = `Блок «${groupLabel(key)}» свёрнут`;
  }

  // The cards of closed blocks lie over the canvas as vector pictures and follow their nodes. They do not take the
  // pointer: the node underneath does.
  const cardLayer = element('div', 'graph-cards');
  cardLayer.setAttribute('aria-hidden', 'true');
  view.append(cardLayer);
  const cardViews = new Map();

  const fileFaceLayer = element('div', 'graph-file-faces');
  fileFaceLayer.setAttribute('aria-hidden', 'true');
  view.append(fileFaceLayer);
  const fileFaceViews = new Map();

  function coverCanvas(layer) {
    const area = canvas.parentElement.getBoundingClientRect(); // the frame: the canvas is wider than it while a splitter is dragged
    const origin = view.getBoundingClientRect();
    Object.assign(layer.style, { left: `${area.left - origin.left}px`, top: `${area.top - origin.top}px`, width: `${area.width}px`, height: `${area.height}px` });
  }

  function placeFileFaces() {
    if (!useDomFaces) return;
    const visibleNodes = fileNodes().filter((node) => node.visible());
    const shown = new Set(visibleNodes.map((node) => node.id()));
    for (const [id, el] of fileFaceViews) {
      if (!shown.has(id)) { el.remove(); fileFaceViews.delete(id); }
    }
    if (!shown.size || !visible()) return;
    coverCanvas(fileFaceLayer);
    const zoomLevel = graph.zoom();
    const isOneToOne = Math.abs(zoomLevel - 1) < 0.002;
    visibleNodes.forEach((node) => {
      const id = node.id();
      const meta = node.data('faceMeta');
      if (!meta) return;
      let face = fileFaceViews.get(id);
      if (!face) {
        face = element('div', 'graph-node-face');
        const head = element('div', 'graph-node-face-head');
        const dot = element('i', 'graph-node-face-dot');
        const name = element('span', 'graph-node-face-name');
        const num = element('span', 'graph-node-face-num');
        head.append(dot, name, num);
        const sub = element('div', 'graph-node-face-sub');
        face.append(head, sub);
        face._refs = { dot, name, num, sub };
        fileFaceViews.set(id, face);
        fileFaceLayer.append(face);
      }
      const key = `${meta.role}|${meta.filename}|${meta.subtitle}|${meta.number}`;
      if (face._key !== key) {
        face._key = key;
        face._refs.dot.style.background = `var(--role-${meta.role}, var(--accent))`;
        face._refs.name.textContent = meta.filename;
        face._refs.num.textContent = meta.number ? String(meta.number) : '';
        face._refs.num.hidden = !meta.number;
        face._refs.sub.textContent = meta.subtitle;
        face._refs.sub.hidden = !meta.subtitle;
      }
      const w = node.data('width');
      const h = node.data('height');
      const at = node.renderedPosition();
      const left = at.x - (w * zoomLevel) / 2;
      const top = at.y - (h * zoomLevel) / 2;
      face.style.width = `${w}px`;
      face.style.height = `${h}px`;
      face.style.transform = isOneToOne
        ? `translate(${Math.round(left)}px, ${Math.round(top)}px)`
        : `translate(${left}px, ${top}px) scale(${zoomLevel})`;
      face.classList.toggle('is-muted', node.hasClass('is-muted') || node.hasClass('is-faint'));
    });
  }
  graph.on('render', placeFileFaces);

  function placeCards() {
    const nodes = activeMode === 'free' ? graph.nodes('.block') : graph.collection();
    const shown = new Set(nodes.map((node) => node.data('key')));
    for (const [key, card] of cardViews) {
      if (!shown.has(key)) { card.remove(); cardViews.delete(key); }
    }
    if (!shown.size) return;
    coverCanvas(cardLayer);
    const zoomLevel = graph.zoom();
    nodes.forEach((node) => {
      const key = node.data('key');
      let card = cardViews.get(key);
      if (!card) {
        card = element('div', 'graph-block-card');
        card.style.setProperty('--block-accent', `var(--role-${blocks().byKey.get(key).role}, var(--accent))`);
        cardViews.set(key, card);
        cardLayer.append(card);
      }
      if (card.markup !== node.data('card')) {
        card.markup = node.data('card');
        card.innerHTML = card.markup; // made by blockCard, which escapes every text
      }
      const at = node.renderedPosition();
      Object.assign(card.style, {
        left: `${at.x - (CARD.w * zoomLevel) / 2}px`, top: `${at.y - (CARD.h * zoomLevel) / 2}px`,
        width: `${CARD.w * zoomLevel}px`, height: `${CARD.h * zoomLevel}px`, borderRadius: `${12 * zoomLevel}px`,
      });
      for (const state of ['is-hover', 'is-focused', 'is-muted', 'is-faint', 'is-filtered']) card.classList.toggle(state, node.hasClass(state));
    });
  }
  graph.on('render', placeCards);

  // Every open block carries its own way to close it: a button at the corner of its frame. The buttons lie over the
  // canvas, so they are real buttons for the keyboard and the screen reader, and follow the frames as the graph moves.
  const folds = element('div', 'graph-folds');
  view.append(folds);
  const foldButtons = new Map();
  function placeFolds() {
    const frames = activeMode === 'free' ? graph.nodes('.folder').filter((node) => !node.hasClass('is-filtered')) : graph.collection();
    const shown = new Set(frames.map((node) => node.data('key')));
    for (const [key, button] of foldButtons) {
      if (!shown.has(key)) { button.remove(); foldButtons.delete(key); }
    }
    if (!shown.size) return;
    coverCanvas(folds);
    frames.forEach((node) => {
      const key = node.data('key');
      let button = foldButtons.get(key);
      if (!button) {
        button = element('button', 'command graph-fold', '−');
        button.type = 'button';
        button.addEventListener('click', () => {
          const focused = document.activeElement === button;
          foldBlock(key);
          if (focused) blocksButton?.focus();
        });
        foldButtons.set(key, button);
        folds.append(button);
      }
      const box = node.renderedBoundingBox({ includeLabels: false, includeOverlays: false });
      button.title = `Свернуть блок «${groupLabel(key)}»`;
      button.setAttribute('aria-label', button.title);
      button.style.left = `${box.x2}px`;
      button.style.top = `${box.y1}px`;
    });
  }
  graph.on('render', placeFolds);

  // Finds an arrow close to the point of a click, because thin lines are hard to hit exactly.
  function edgeNear(position) {
    let best = null;
    let bestDistance = 8;
    graph.edges().forEach((candidate) => {
      if (!candidate.visible()) return;
      const bends = candidate.hasClass('scheme') && !candidate.hasClass('straight') ? (candidate.renderedSegmentPoints() ?? []) : [];
      const distance = distanceToPolyline(position, [candidate.renderedSourceEndpoint(), ...bends, candidate.renderedTargetEndpoint()]);
      if (distance < bestDistance) { best = candidate; bestDistance = distance; }
    });
    return best;
  }

  // A folder frame with nothing left inside disappears together with its files.
  function syncFolders() {
    graph.nodes('.folder').forEach((folder) => { folder.toggleClass('is-filtered', folder.children().every((child) => child.hasClass('is-filtered') || child.hasClass('is-hidden-kind'))); });
  }

  // `still` leaves the camera alone: what was pressed on the picture is already in front of the person.
  function selectPath(path, { still = false } = {}) {
    clearSelection();
    selectedPath = path;
    if (picker) picker.value = path;
    if (open) open.disabled = !path;
    const filtering = Boolean(currentFilter());
    if (fitButton) fitButton.disabled = !matches.size;
    if (zoomIn) zoomIn.disabled = !matches.size;
    if (zoomOut) zoomOut.disabled = !matches.size;
    const redrawn = showFiles(path ? [path] : [], true);
    drawCards();
    highlight();
    describe();
    if (path && getPlace() === 'right') revealInspector();
    if (path) {
      status.textContent = path;
      if (!still) centerSelection();
    } else {
      if (redrawn) fit(); // a block has closed, the map has moved
      status.textContent = filtering && !matches.size ? 'Файлы не найдены.' : '';
    }
    onSelectPath?.(path);
    emitState();
  }

  function updateMatches() {
    populatePicker();
    const firstMatch = currentFilter() ? matches.values().next().value : '';
    selectPath(matches.has(selectedPath) ? selectedPath : firstMatch ?? '');
  }

  // Right-angle arrows of "Схема": found again from where the blocks stand now, whenever one of them is moved.
  function routeScheme() {
    const boxes = new Map(fileNodes().map((node) => [node.id(), { x: node.position('x'), y: node.position('y'), w: node.data('width'), h: node.data('height') }]));
    graph.batch(() => {
      for (const route of routeEdges(boxes, edges)) {
        const { weights, distances } = bendsAsSegments(route, SEGMENT_SIDE);
        const edge = graph.getElementById(`import-${route.index}`);
        edge.data({
          segW: weights.join(' ') || '0.5', segD: distances.join(' ') || '0', // a straight arrow still needs valid numbers
          srcEp: `${route.start.x - route.from.x}px ${route.start.y - route.from.y}px`,
          tgtEp: `${route.end.x - route.to.x}px ${route.end.y - route.to.y}px`,
        });
        edge.toggleClass('straight', route.bends.length === 0);
      }
    });
  }

  function showMode(mode) {
    if (mode === 'free') drawBlocks();
    else graph.batch(() => {
      removeBlocks();
      const saved = schemeMoved ?? layerPositions;
      fileNodes().positions((node) => positionOf(saved, node.id()));
      routeScheme();
    });
    graph.batch(() => { fileEdges().toggleClass('scheme', mode === 'scheme'); });
  }

  function changeLayout() {
    if (activeMode === layoutMode) return;
    const first = activeMode === null;
    if (activeMode === 'scheme') rememberScheme();
    activeMode = layoutMode;
    // The description of a block or of a joined arrow belongs to the map only.
    if (activeMode !== 'free') { selectedBlock = ''; selectedBundle = null; }
    peekKey = null;
    showMode(activeMode);
    if (selectedPath) showFiles([selectedPath], true);
    highlight();
    if (!first) describe();
    decorate();
    syncBlocksButton();
    syncReset();
    graph.forceRender();
    // The two views are far apart on the canvas, so the camera goes to the new picture instead of staying where the old one was.
    if (!first) {
      if (selectedPath) centerSelection();
      else fit();
    }
  }

  // Puts the blocks of the view that is open back where they started; the other views keep what the person made of them.
  function resetLayout() {
    if (activeMode === 'free') {
      blockShift.clear();
      fileShift.clear();
      drawBlocks();
      syncReset();
      highlight();
    } else {
      schemeMoved = null;
      graph.batch(() => {
        fileNodes().positions((node) => positionOf(layerPositions, node.id()));
        routeScheme();
      });
    }
    syncReset();
    fit();
  }

  // In "Схема" the arrows follow a block while it is dragged; a very large graph is routed only when the block is let go.
  let reroute = 0;
  const LIVE_ROUTING_LIMIT = 150;
  graph.on('drag', 'node', () => {
    if (activeMode !== 'scheme' || fileNodes().length > LIVE_ROUTING_LIMIT || reroute) return;
    reroute = requestAnimationFrame(() => { reroute = 0; routeScheme(); });
  });
  let grabbedAt = null; // where the block stood when it was taken
  graph.on('grabon', 'node', (event) => { grabbedAt = { ...event.target.position() }; });
  graph.on('dragfreeon', 'node', (event) => {
    if (reroute) { cancelAnimationFrame(reroute); reroute = 0; }
    const node = event.target;
    node.position({ x: Math.round(node.position('x')), y: Math.round(node.position('y')) });
    if (activeMode === 'scheme') { routeScheme(); rememberScheme(); }
    else if (grabbedAt) {
      const moved = { x: node.position('x') - grabbedAt.x, y: node.position('y') - grabbedAt.y };
      const [shifts, id] = node.hasClass('folder') || node.hasClass('block') ? [blockShift, node.data('key')] : [fileShift, node.id()];
      shifts.set(id, shifted(moved, shifts.get(id)));
    }
    syncReset();
  });

  function getModuleGroups() {
    const info = (path) => {
      const role = roleOf(path);
      return {
        path,
        name: base(path),
        folder: folder(path),
        role,
        subtitle: names.get(path) ?? ROLES[role].short,
        number: numbers.get(path) ?? 0,
        url: graph.getElementById(path).data('url'),
      };
    };
    if (hasBlocks()) {
      return blocks().list.map((block) => ({
        key: block.key,
        title: block.title,
        items: block.paths.map(info),
      }));
    }
    return [{
      key: 'all',
      title: 'Модули',
      items: [...paths].sort((a, b) => (a < b ? -1 : 1)).map(info),
    }];
  }

  let emitQueued = false;
  function emitState() {
    if (!onStateChange || emitQueued) return;
    emitQueued = true;
    queueMicrotask(() => {
      emitQueued = false;
      if (signal.aborted) return;
      const roleValues = [...roles.values()];
      onStateChange({
        layoutMode: activeMode ?? layoutMode,
        zoomPercent: Math.round(graph.zoom() * 100),
        showNumbers,
        hasReadingOrder: order.length > 1,
        showDescriptions,
        showTests,
        hasTests: roleValues.includes('test'),
        showConfigs,
        hasConfigs: roleValues.includes('config'),
        canReset: isMoved(),
        hasBlocks: activeMode === 'free' && hasBlocks(),
        allBlocksOpen: activeMode === 'free' && hasBlocks() && allOpen(),
        selectedPath,
        groups: getModuleGroups(),
        roles: Object.fromEntries(roles),
      });
    });
  }

  function zoom(factor) {
    const level = Math.min(graph.maxZoom(), Math.max(graph.minZoom(), graph.zoom() * factor));
    graph.zoom({ level, renderedPosition: { x: graph.width() / 2, y: graph.height() / 2 } });
    snapPan();
    refreshCardResolution(true);
    emitState();
  }

  function setZoom(level) {
    const clamped = Math.min(graph.maxZoom(), Math.max(graph.minZoom(), level));
    graph.zoom({ level: clamped, renderedPosition: { x: graph.width() / 2, y: graph.height() / 2 } });
    snapPan();
    refreshCardResolution(true);
    emitState();
  }

  graph.on('zoom', () => {
    refreshCardResolution(false);
    emitState();
  });

  graph.on('tap', (event) => {
    if (event.target !== graph) return;
    const near = edgeNear(event.renderedPosition);
    if (near) tapEdge(near);
    else selectPath('');
  });
  const tapEdge = (edge) => (edge.hasClass('bundle') ? selectBundle(edge.data()) : selectEdge(edges[edge.data('index')]));
  graph.on('tap', 'node', (event) => {
    const node = event.target;
    if (!node.hasClass('block') && !node.hasClass('folder')) selectPath(node.id(), { still: true });
  });
  // `onetap` comes only when no second click followed, so a double click never brings up the inspector.
  graph.on('onetap', 'node.folder, node.block', (event) => selectBlock(event.target.data('key')));
  graph.on('dbltap', 'node.folder, node.block', (event) => flipBlock(event.target.data('key')));
  graph.on('tap', 'edge', (event) => tapEdge(event.target));
  // The block or the arrow under the pointer lights up and the cursor becomes a hand: both can be pressed.
  let hovered = null;
  function hover(target) {
    if (hovered === target) return;
    hovered?.removeClass('is-hover');
    graph.edges().removeClass('is-peek is-faint');
    graph.nodes().removeClass('is-faint');
    hovered = target;
    hovered?.addClass('is-hover');
    if (hovered?.isNode()) {
      const edgesOfNode = hovered.connectedEdges();
      edgesOfNode.addClass('is-peek');
      graph.edges().not(edgesOfNode).addClass('is-faint');
    }
    // Around a block or a file only what it is joined with stays bright.
    if (hovered?.isNode()) {
      const near = hovered.closedNeighborhood();
      graph.nodes().not('.folder').not(near.union(near.filter('.folder').children())).addClass('is-faint');
    }
    canvas.style.cursor = target ? 'pointer' : '';
    placeCards();
  }
  graph.on('mousemove', (event) => {
    const { target } = event;
    if (target === graph) hover(edgeNear(event.renderedPosition)); // thin arrows are found by distance, not by an exact hit
    else if (target.isEdge() || !(target.hasClass('folder') || target.hasClass('is-filtered'))) hover(target);
    else hover(null);
  });
  graph.on('mouseout', (event) => { if (event.target === graph) hover(null); });
  blocksButton?.addEventListener('click', toggleAll, { signal });
  query?.addEventListener('input', updateMatches, { signal });
  query?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    if (picker && !picker.disabled) picker.focus();
  }, { signal });
  picker?.addEventListener('change', () => selectPath(picker.value), { signal });
  for (const button of layoutButtons) {
    button.addEventListener('click', () => {
      layoutMode = button.dataset.layout;
      for (const other of layoutButtons) other.setAttribute('aria-pressed', String(other === button));
      changeLayout();
    }, { signal });
  }
  // Escape shrinks the wide card back, wherever the focus is (the button that had it is redrawn when another file is chosen).
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || view.hidden || !view.isConnected) return;
    if (details.collapseWide()) { event.preventDefault(); event.stopPropagation(); }
  }, { signal, capture: true });
  controls?.addEventListener('submit', (event) => {
    event.preventDefault();
    if (selectedPath) openFile(graph.getElementById(selectedPath).data('url'));
  }, { signal });
  orderButton?.addEventListener('click', () => {
    showNumbers = !showNumbers;
    orderButton.setAttribute('aria-pressed', String(showNumbers));
    decorate();
    emitState();
  }, { signal });
  const stopPlace = subscribePlace((place) => {
    placeDock();
    if (place === 'right') revealInspector();
    else if (selectedPath) centerSelection();
  });
  signal.addEventListener('abort', stopPlace);
  placeDock();
  fitButton?.addEventListener('click', fit, { signal });
  resetButton?.addEventListener('click', resetLayout, { signal });
  zoomIn?.addEventListener('click', () => zoom(1.25), { signal });
  zoomOut?.addEventListener('click', () => zoom(.8), { signal });
  // ---- The AI of the graph: names of the blocks, roles by meaning, groups and the order of reading ----------------------
  // The picture is drawn at once from the imports; what the AI says arrives a little later and is kept for this snapshot.
  const roleClasses = Object.keys(ROLES).map((role) => `role-${role}`).join(' ');

  function applyOverview({ files: described, groups, reading_order: reading }) {
    // A person who has already moved blocks in "Свободно" keeps them: the new groups would not match their places.
    const keepFree = blockShift.size > 0 || fileShift.size > 0;
    for (const { path, name, role } of described) {
      if (!roles.has(path)) continue;
      names.set(path, name);
      if (ROLES[role] && roleOf(path) !== 'test') roles.set(path, role);
    }
    if (!keepFree) {
      groupOfPath.clear();
      groupAbout.clear();
      for (const group of groups) {
        groupAbout.set(`ai:${group.name}`, group.description);
        for (const path of group.paths) if (roles.has(path)) groupOfPath.set(path, `ai:${group.name}`);
      }
      openedKeys = null;
      peekKey = null;
      selectedBlock = '';
      selectedBundle = null;
    }
    const known = reading.filter((path) => roles.has(path));
    if (known.length > 1) {
      if (order.length < 2) showNumbers = managed || Boolean(orderButton);
      order = known;
      numbers = layoutNumbers(order, layers);
    }
    graph.batch(() => fileNodes().forEach((node) => {
      node.removeClass(roleClasses);
      node.addClass(`role-${roleOf(node.id())}`);
    }));
    renderKey();
    syncOrderButton();
    blockCache = null;
    if (activeMode === 'free') {
      drawBlocks();
      if (selectedPath) showFiles([selectedPath], true);
      highlight();
      fit();
    }
    if (activeMode !== null) {
      populatePicker();
      describe();
    }
    decorate();
    syncReset();
  }

  // Normally the AI has already read the project while it was being opened and the answer comes with the graph, so the first
  // picture is complete. Only a project opened without that (no model then) asks again, silently: if the AI is still not there,
  // the graph stays as drawn, with groups by folder and roles by file name.
  function loadOverview() {
    if (!overviewUrl) return;
    fetch(overviewUrl, { signal, headers: { Accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => { if (data?.available && data.overview) applyOverview(data.overview); })
      .catch(() => {});
  }

  if (savedOverview) applyOverview(savedOverview);
  for (const button of layoutButtons) button.setAttribute('aria-pressed', String(button.dataset.layout === layoutMode));
  populatePicker();
  changeLayout();
  updateMatches();
  syncReset();
  if (!savedOverview) loadOverview();

  let fitted = false;
  let wasHidden = false;
  const observer = new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    if (!width || !height) {
      wasHidden = true;
      return;
    }
    if (!fitted) {
      fitted = true;
      wasHidden = false;
      if (selectedPath) centerSelection();
      else fit();
      snapPan();
      decorate(quantizeScale());
    } else {
      graph.resize();
      snapPan();
      if (wasHidden) {
        wasHidden = false;
        decorate(quantizeScale());
      } else {
        refreshCardResolution(true);
      }
      graph.forceRender();
    }
  });
  observer.observe(canvas);
  graph.on('pan', schedulePanSnap);
  document.fonts?.ready?.then(() => {
    if (!signal.aborted && fitted) {
      snapPan();
      decorate(quantizeScale());
    }
  });
  const frameObserver = new ResizeObserver(() => { placeCards(); placeFileFaces(); placeFolds(); });
  frameObserver.observe(canvas.parentElement);
  emitState();

  const destroy = () => {
    if (zoomRefreshTimer) clearTimeout(zoomRefreshTimer);
    if (panSnapTimer) clearTimeout(panSnapTimer);
    splitter.destroy();
    view.style.removeProperty('--details-height');
    details.panel.remove();
    key?.remove();
    folds.remove();
    cardLayer.remove();
    fileFaceLayer.remove();
    listeners.abort();
    observer.disconnect();
    frameObserver.disconnect();
    themeObserver.disconnect();
    graph.destroy();
  };

  return {
    destroy,
    setLayout(mode) {
      if (mode !== 'scheme' && mode !== 'free') return;
      layoutMode = mode;
      for (const other of layoutButtons) other.setAttribute('aria-pressed', String(other.dataset.layout === mode));
      changeLayout();
      emitState();
    },
    setShowNumbers(value) {
      showNumbers = Boolean(value);
      syncOrderButton();
      decorate();
      emitState();
    },
    setShowDescriptions(value) {
      showDescriptions = Boolean(value);
      decorate();
      emitState();
    },
    setShowTests(value) {
      showTests = Boolean(value);
      highlight();
      if (activeMode === 'scheme') routeScheme();
      emitState();
    },
    setShowConfigs(value) {
      showConfigs = Boolean(value);
      highlight();
      if (activeMode === 'scheme') routeScheme();
      emitState();
    },
    selectModule(path, opts) {
      selectPath(path, opts);
    },
    openModule(path) {
      const node = graph.getElementById(path);
      if (node.nonempty() && node.data('url')) openFile(node.data('url'));
    },
    setFilterQuery(value) {
      filterText = String(value ?? '');
      updateMatches();
    },
    zoomBy: zoom,
    setZoom,
    fit,
    resetLayout,
    toggleAllBlocks: toggleAll,
  };
}
