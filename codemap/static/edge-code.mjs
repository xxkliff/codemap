import { plural } from './dependency-layers.mjs';

const KEYWORDS = new Set([
  'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally',
  'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try',
  'while', 'with', 'yield', 'None', 'True', 'False',
]);
const TOKEN = /#.*$|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|\b\d[\d_.]*\b|\b[A-Za-z_]\w*\b/g;

// Splits a line of Python into pieces for light syntax colouring.
export function highlightPython(text) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const [value] = match;
    if (match.index > last) parts.push({ text: text.slice(last, match.index), kind: '' });
    let kind = '';
    if (value.startsWith('#')) kind = 'comment';
    else if (value[0] === '"' || value[0] === "'") kind = 'string';
    else if (/^\d/.test(value)) kind = 'number';
    else if (KEYWORDS.has(value)) kind = 'keyword';
    parts.push({ text: value, kind });
    last = match.index + value.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), kind: '' });
  return parts;
}

// Line range around a line, clipped to the file. Lines are numbered from 1.
export function windowAround(total, line, before = 1, after = 1) {
  return [Math.max(1, line - before), Math.min(total, line + after)];
}

// Joins overlapping or neighbouring ranges so that a snippet has no pointless gaps.
export function mergeRanges(ranges) {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [start, end] of sorted) {
    const last = merged.at(-1);
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, text, onClick) {
  const node = element('button', className, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

const base = (path) => path.split('/').at(-1);
const lineText = (lines) => (lines.length === 1 ? `стр. ${lines[0]}` : `стр. ${lines.join(', ')}`);
const uniqueSorted = (numbers) => [...new Set(numbers)].sort((a, b) => a - b);
const codeLine = (name, kind) => (kind === 'function' ? `${name}()` : name);

function codeRow(number, text, mark) {
  const row = element('div', mark ? `code-row ${mark}` : 'code-row');
  row.dataset.line = String(number);
  const code = element('code', 'code-text');
  const parts = highlightPython(text);
  if (parts.length) {
    for (const part of parts) {
      if (part.kind) code.append(element('span', `syntax-${part.kind}`, part.text));
      else code.append(part.text);
    }
  } else {
    code.textContent = ' ';
  }
  row.append(element('span', 'code-ln', String(number)), code);
  return row;
}

// A block of code lines made of the given ranges; marks maps a line to its highlight class.
function codeBlock(lines, ranges, marks) {
  const block = element('div', 'code-block');
  let previous = 0;
  for (const [start, end] of ranges) {
    if (previous && start > previous + 1) block.append(element('div', 'code-gap', '⋯'));
    for (let number = start; number <= end; number += 1) block.append(codeRow(number, lines[number - 1] ?? '', marks.get(number)));
    previous = end;
  }
  return block;
}

const cache = new Map();

function fetchCode(url, edge, signal) {
  const key = `${url}|${edge.source}|${edge.target}`;
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  const query = `&source=${encodeURIComponent(edge.source)}&target=${encodeURIComponent(edge.target)}`;
  return fetch(`${url}${query}`, { signal, headers: { Accept: 'application/json' } }).then(async (response) => {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `ошибка ${response.status}`);
    cache.set(key, data);
    return data;
  });
}

function sentence(edge) {
  const names = edge.names.length ? edge.names.join(', ') : 'файл целиком';
  const owners = [...new Set(edge.uses.map((use) => use.owner).filter((owner) => owner !== '<модуль>'))];
  const parts = [`${base(edge.source)} берёт из ${base(edge.target)}: ${names}.`];
  if (edge.uses.length) {
    const count = uniqueSorted(edge.uses.map((use) => use.line)).length;
    const where = owners.length ? ` — в ${owners.slice(0, 3).map((owner) => `${owner}()`).join(', ')}${owners.length > 3 ? ' и других' : ''}` : '';
    parts.push(`Используется в ${count} ${plural(count, 'месте', 'местах', 'местах')}${where}.`);
  } else {
    parts.push('Прямого использования имён в коде не нашли: возможно, файл только подключают.');
  }
  return parts.join(' ');
}

// The block shown after a click on an arrow: where two files are joined by an import.
export function createEdgeView(edge, { edgeCodeUrl, onSelect, onClose, openPath, setExpanded, explanation = null }) {
  const view = element('section', 'edge-view');
  view.setAttribute('aria-label', `Связь ${base(edge.source)} → ${base(edge.target)}`);
  const request = new AbortController();
  let data = null;
  let expanded = false;
  let failure = '';
  let redraw = () => {};
  const openDefinitions = new Set();
  let allUses = false;

  const marksFor = () => {
    const source = new Map();
    const target = new Map();
    for (const line of edge.lines) source.set(line, 'is-import');
    for (const use of edge.uses) if (!source.has(use.line)) source.set(use.line, 'is-use');
    for (const definition of data?.definitions ?? []) {
      target.set(definition.start, 'is-def');
      for (let line = definition.start + 1; line <= definition.end; line += 1) target.set(line, 'is-body');
    }
    return { source, target };
  };

  const fileButton = (path) => {
    const node = button('graph-link', base(path), () => onSelect(path));
    node.title = path;
    return node;
  };

  function header() {
    const head = element('header', 'edge-head');
    const title = element('h2', 'edge-title');
    title.append(element('span', 'edge-kicker', 'Связь'), fileButton(edge.source), element('span', 'edge-arrow', '→'), fileButton(edge.target));
    const chips = element('span', 'graph-chips');
    for (const name of edge.names) chips.append(element('code', 'graph-chip', name));
    title.append(chips);
    const actions = element('div', 'graph-details-actions');
    const toggle = button('command edge-expand', expanded ? 'Свернуть' : 'Раскрыть код', () => setView(!expanded));
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.disabled = !data;
    actions.append(toggle, button('command', 'Закрыть', onClose));
    head.append(title, actions);
    return head;
  }

  function snippetCard(title, meta, lead) {
    const card = element('div', 'graph-card code-card');
    const head = element('h3');
    head.append(title, element('span', 'code-meta', meta));
    card.append(head);
    if (lead) card.append(element('p', 'graph-lead', lead));
    return card;
  }

  function importCard(marks) {
    const card = snippetCard('1 · Где подключено', `${base(edge.source)} · ${lineText(edge.lines)}`);
    const lines = data.source_lines;
    const shown = edge.lines.slice(0, 3);
    card.append(codeBlock(lines, mergeRanges(shown.map((line) => windowAround(lines.length, line))), marks));
    if (edge.lines.length > shown.length) card.append(element('p', 'graph-lead', `И ещё ${edge.lines.length - shown.length} ${plural(edge.lines.length - shown.length, 'строка', 'строки', 'строк')} импорта.`));
    return card;
  }

  function useCard(marks) {
    const useLines = uniqueSorted(edge.uses.map((use) => use.line));
    const card = snippetCard('2 · Где используется', useLines.length ? `${base(edge.source)} · ${lineText(useLines.slice(0, 4))}${useLines.length > 4 ? '…' : ''}` : base(edge.source));
    if (!useLines.length) {
      card.append(element('p', 'graph-lead', 'Имена подключены, но в коде дальше не найдены — возможно, используются как значения или через строки.'));
      return card;
    }
    const lines = data.source_lines;
    const limit = allUses ? useLines.length : 3;
    const shown = useLines.slice(0, limit);
    card.append(codeBlock(lines, mergeRanges(shown.map((line) => windowAround(lines.length, line))), marks));
    if (useLines.length > 3) {
      const more = button('graph-link', allUses ? 'Показать меньше' : `Показать ещё ${useLines.length - 3}`, () => { allUses = !allUses; draw(); });
      card.append(more);
    }
    return card;
  }

  function definitionCard() {
    const card = snippetCard('3 · Откуда берётся', base(edge.target));
    const definitions = data.definitions;
    if (!definitions.length) {
      card.append(element('p', 'graph-lead', 'Подключается файл целиком, или имя не найдено среди функций и классов верхнего уровня.'));
      return card;
    }
    for (const definition of definitions) {
      const row = element('div', 'edge-definition');
      const open = openDefinitions.has(definition.name);
      const head = element('p', 'edge-definition-head');
      head.append(
        element('span', `graph-kind kind-${definition.kind}`, definition.kind === 'class' ? 'класс' : 'функция'),
        element('code', 'graph-what', codeLine(definition.name, definition.kind)),
        element('span', 'graph-line', ` · стр. ${definition.start}–${definition.end}`),
        button('graph-link', open ? 'Скрыть' : 'Показать', () => {
          if (open) openDefinitions.delete(definition.name); else openDefinitions.add(definition.name);
          draw();
        }),
      );
      row.append(head);
      if (open) {
        const end = Math.min(definition.end, definition.start + 11);
        const marks = new Map([[definition.start, 'is-def']]);
        row.append(codeBlock(data.target_lines, [[definition.start, end]], marks));
        if (end < definition.end) row.append(element('p', 'graph-lead', `Показаны первые строки; всё определение — до стр. ${definition.end}.`));
      }
      card.append(row);
    }
    return card;
  }

  function pane(path, lines, marks, firstLine) {
    const box = element('div', 'edge-pane');
    const head = element('div', 'edge-pane-head');
    head.append(element('code', 'edge-pane-title', base(path)), element('span', 'graph-path', path));
    head.append(button('graph-link', 'Открыть файл', () => openPath(path)));
    const body = element('div', 'edge-pane-body');
    body.tabIndex = 0;
    body.setAttribute('role', 'region');
    body.setAttribute('aria-label', `Код ${base(path)}`);
    body.append(codeBlock(lines, [[1, lines.length]], marks));
    box.append(head, body);
    box.focusPoint = () => {
      const row = body.querySelector(`[data-line="${firstLine}"]`);
      if (row) body.scrollTop = Math.max(0, row.offsetTop - body.clientHeight / 3);
    };
    box.body = body;
    return box;
  }

  function wide(marks) {
    const root = element('div', 'edge-wide');
    const firstSource = Math.min(...edge.lines, ...edge.uses.map((use) => use.line));
    const left = pane(edge.source, data.source_lines, marks.source, firstSource);
    const right = pane(edge.target, data.target_lines, marks.target, data.definitions[0]?.start ?? 1);
    const links = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    links.setAttribute('class', 'edge-links');
    links.setAttribute('aria-hidden', 'true');
    root.append(left, links, right);

    const definitionOf = new Map(data.definitions.map((definition) => [definition.name, definition]));
    const pairs = [];
    for (const line of edge.lines) for (const definition of data.definitions) pairs.push([line, definition.start, 'import']);
    for (const use of edge.uses) {
      const definition = definitionOf.get(use.name);
      if (definition) pairs.push([use.line, definition.start, 'use']);
    }
    let frame = 0;
    redraw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const box = links.getBoundingClientRect();
        if (!box.width) return;
        const inside = (row, body) => {
          if (!row) return null;
          const rect = row.getBoundingClientRect();
          const bounds = body.getBoundingClientRect();
          const middle = rect.top + rect.height / 2;
          return middle >= bounds.top && middle <= bounds.bottom ? middle - box.top : null;
        };
        links.replaceChildren();
        links.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
        for (const [from, to, kind] of pairs.slice(0, 40)) {
          const y1 = inside(left.body.querySelector(`[data-line="${from}"]`), left.body);
          const y2 = inside(right.body.querySelector(`[data-line="${to}"]`), right.body);
          if (y1 === null || y2 === null) continue;
          const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          const half = box.width / 2;
          path.setAttribute('d', `M0 ${y1} C${half} ${y1} ${half} ${y2} ${box.width} ${y2}`);
          path.setAttribute('class', `edge-link edge-link-${kind}`);
          links.append(path);
        }
      });
    };
    for (const side of [left, right]) side.body.addEventListener('scroll', redraw, { passive: true });
    requestAnimationFrame(() => { left.focusPoint(); right.focusPoint(); redraw(); });
    return root;
  }

  function draw() {
    view.replaceChildren(header(), element('p', 'edge-lead', sentence(edge)));
    if (explanation && !expanded) view.append(explanation); // the wide view is for the code alone
    if (failure) {
      view.append(element('p', 'graph-lead', `Не удалось загрузить код: ${failure}`));
      view.append(button('graph-link', 'Повторить', load));
      return;
    }
    if (!data) {
      view.append(element('p', 'graph-lead graph-loading', 'Загружаем код обоих файлов…'));
      return;
    }
    const marks = marksFor();
    view.classList.toggle('is-expanded', expanded);
    if (expanded) {
      view.append(wide(marks));
      const note = element('p', 'edge-note');
      const useLines = uniqueSorted(edge.uses.map((use) => use.line));
      note.append(
        element('span', 'edge-swatch is-import'), ` импорт — ${lineText(edge.lines)}`,
        element('span', 'edge-swatch is-use'), useLines.length ? ` использование — ${lineText(useLines.slice(0, 6))}${useLines.length > 6 ? '…' : ''}` : ' использований не найдено',
        element('span', 'edge-swatch is-def'), ' определение',
      );
      view.append(note);
      if (data.truncated) view.append(element('p', 'graph-lead', 'Очень длинные файлы показаны не целиком.'));
      return;
    }
    const cards = element('div', 'edge-cards');
    cards.append(importCard(marks.source), useCard(marks.source));
    view.append(cards, definitionCard());
    if (data.truncated) view.append(element('p', 'graph-lead', 'Очень длинные файлы показаны не целиком.'));
  }

  function setView(value) {
    expanded = value;
    setExpanded(value);
    view.classList.toggle('is-expanded', value);
    draw();
    view.querySelector('.edge-expand')?.focus();
  }

  function load() {
    failure = '';
    draw();
    if (!edgeCodeUrl) { failure = 'нет адреса'; draw(); return; }
    fetchCode(edgeCodeUrl, edge, request.signal)
      .then((result) => { data = result; draw(); })
      .catch((error) => { if (!request.signal.aborted) { failure = error.message; draw(); } });
  }

  view.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && expanded) { event.stopPropagation(); setView(false); }
  });
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => redraw()) : null;
  resizeObserver?.observe(view);
  load();
  return { element: view, destroy: () => { request.abort(); resizeObserver?.disconnect(); setExpanded(false); } };
}
