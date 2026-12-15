// Pure helpers of the block map (the free view of the import graph): which blocks a project has, how they are joined,
// where they stand and how a closed block looks. They know nothing about the page, so they can be tested without a browser.
// Nothing here is random: the same project always gives the same picture.
import { plural } from './dependency-layers.mjs';

export const LARGE_PROJECT = 50; // from this many files the free view starts as a map of closed blocks
export const CARD = { w: 300, h: 156 };

const CELL_WIDTH = 232;
const CELL_HEIGHT = 96;
const GAP_X = 90;
const GAP_Y = 100;
const FRAME_PAD = 22;
const FRAME_TITLE = 30;
const MAX_ROWS = 3; // screens are wide: more rows make the map too small to read
const ALL_LINKS_LIMIT = 12; // a map with this few arrows shows them all
const ROLE_ORDER = ['entry', 'core', 'data', 'output', 'config', 'errors', 'helper', 'middle', 'base', 'alone', 'test'];

export const blockId = (key) => `block:${key}`;
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Files of every block in the order they are worth opening: reading number first, then the most imported.
export function buildBlocks(paths, edges, { groupOf, labelOf, descriptionOf = () => '', roleOf, numbers = new Map() }) {
  const importers = new Map(paths.map((path) => [path, new Set()]));
  for (const { source, target } of edges) importers.get(target)?.add(source);
  const usedBy = (path) => importers.get(path).size;
  const numberOf = (path) => numbers.get(path) ?? Number.MAX_SAFE_INTEGER;
  const members = new Map();
  for (const path of paths) {
    const key = groupOf(path);
    if (!members.has(key)) members.set(key, []);
    members.get(key).push(path);
  }
  const blocks = [...members].map(([key, list]) => {
    list.sort((a, b) => numberOf(a) - numberOf(b) || usedBy(b) - usedBy(a) || byName(a, b));
    const tally = new Map();
    for (const path of list) tally.set(roleOf(path), (tally.get(roleOf(path)) ?? 0) + 1);
    const [role] = [...tally].sort((a, b) => b[1] - a[1] || ROLE_ORDER.indexOf(a[0]) - ROLE_ORDER.indexOf(b[0]))[0];
    return {
      key, title: labelOf(key), description: descriptionOf(key), paths: list, role,
      testsOnly: list.every((path) => roleOf(path) === 'test'), first: numberOf(list[0]),
    };
  });
  blocks.sort((a, b) => Number(a.testsOnly) - Number(b.testsOnly) || a.first - b.first
    || b.paths.length - a.paths.length || byName(a.key, b.key));
  // Blocks are numbered too: the block with the first file to read is block 1.
  let number = 0;
  for (const block of blocks) block.number = block.first < Number.MAX_SAFE_INTEGER ? (number += 1) : 0;
  return blocks;
}

// Arrows between blocks: how many imports lead from one block to another.
export function blockLinks(edges, groupOf) {
  const links = new Map();
  edges.forEach(({ source, target }, index) => {
    const from = groupOf(source);
    const to = groupOf(target);
    if (from === to) return;
    const id = JSON.stringify([from, to]);
    if (!links.has(id)) links.set(id, { id, from, to, indexes: [] });
    links.get(id).indexes.push(index);
  });
  return [...links.values()].map((link) => ({ ...link, count: link.indexes.length }));
}

// What is drawn instead of the imports that end in a closed block: one arrow per pair of visible things.
export function bundleEdges(edges, groupOf, open) {
  const bundles = new Map();
  edges.forEach(({ source, target }, index) => {
    const from = groupOf(source);
    const to = groupOf(target);
    const tail = open.has(from) ? source : blockId(from);
    const head = open.has(to) ? target : blockId(to);
    if ((tail === source && head === target) || tail === head) return; // the real arrow is visible, or it stays inside a block
    const id = JSON.stringify([tail, head]);
    if (!bundles.has(id)) bundles.set(id, { id, source: tail, target: head, from, to, indexes: [] });
    bundles.get(id).indexes.push(index);
  });
  return [...bundles.values()].map((bundle) => ({ ...bundle, count: bundle.indexes.length }));
}

// Which arrows stay on the map while nothing is pointed at: the two heaviest of every block and all the really heavy ones.
// Arrows of the tests go everywhere and say nothing about how the program is built.
export function strongLinks(links, isTestBlock = () => false) {
  const own = links.filter(({ from }) => !isTestBlock(from));
  if (own.length <= ALL_LINKS_LIMIT) return new Set(own.map(({ id }) => id));
  const heaviest = Math.max(...own.map(({ count }) => count));
  const strong = new Set(own.filter(({ count }) => count >= heaviest * .4).map(({ id }) => id));
  const bySource = new Map();
  for (const link of own) bySource.set(link.from, [...(bySource.get(link.from) ?? []), link]);
  for (const list of bySource.values()) {
    for (const { id } of list.sort((a, b) => b.count - a.count || byName(a.id, b.id)).slice(0, 2)) strong.add(id);
  }
  return strong;
}

// Rows of the map, top to bottom: a block stands above the blocks it mostly imports. Cycles between blocks are usual, so
// first the blocks are put in a line with as much import weight as possible pointing forward (greedy ordering), and only
// the forward arrows make the rows. Blocks without any link and the tests end the bottom row.
export function blockRows(blocks, links) {
  const code = blocks.filter((block) => !block.testsOnly).map((block) => block.key);
  const inCode = new Set(code);
  const own = links.filter(({ from, to }) => inCode.has(from) && inCode.has(to));
  const linked = new Set(own.flatMap(({ from, to }) => [from, to]));

  const left = new Set(code.filter((key) => linked.has(key)));
  const head = [];
  const tail = [];
  const weight = (key, end) => own.reduce((sum, link) => (
    link[end] === key && left.has(link.from) && left.has(link.to) ? sum + link.count : sum), 0);
  while (left.size) {
    const sink = [...left].find((key) => !weight(key, 'from'));
    if (sink !== undefined) { left.delete(sink); tail.unshift(sink); continue; }
    const pull = (key) => weight(key, 'from') - weight(key, 'to');
    const source = [...left].find((key) => !weight(key, 'to')) ?? [...left].sort((a, b) => pull(b) - pull(a))[0];
    left.delete(source);
    head.push(source);
  }
  const line = [...head, ...tail];
  const place = new Map(line.map((key, index) => [key, index]));
  const depth = new Map(line.map((key) => [key, 0]));
  for (const key of line) {
    for (const link of own) {
      if (link.from === key && place.get(link.to) > place.get(key)) depth.set(link.to, Math.max(depth.get(link.to), depth.get(key) + 1));
    }
  }
  // A long chain would make a tall thin picture that cannot be read on a wide screen, so the rows are squeezed.
  const count = line.length ? Math.max(...depth.values()) + 1 : 0;
  const rows = [];
  for (const key of code.filter((item) => linked.has(item))) {
    const row = count > MAX_ROWS ? Math.floor((depth.get(key) * MAX_ROWS) / count) : depth.get(key);
    (rows[row] ??= []).push(key);
  }
  const loose = code.filter((key) => !linked.has(key));
  const tests = blocks.filter((block) => block.testsOnly).map((block) => block.key);
  const filled = rows.filter(Boolean);
  const rest = [...loose, ...tests];
  // A row of their own would only make the picture taller; a row that gets too wide is wrapped by the layout.
  if (rest.length) filled.push([...(filled.pop() ?? []), ...rest]);
  return filled;
}

const gridOf = (count) => {
  const columns = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(count * 1.6))));
  return { columns, rows: Math.ceil(count / columns) };
};

export function blockSize(block, open) {
  if (!open) return CARD;
  const { columns, rows } = gridOf(block.paths.length);
  return { w: columns * CELL_WIDTH, h: rows * CELL_HEIGHT + FRAME_TITLE + FRAME_PAD * 2 };
}

// Places of the files of one open block whose middle is at `centre`.
export function blockFiles(block, centre = { x: 0, y: 0 }) {
  const { columns } = gridOf(block.paths.length);
  const { w, h } = blockSize(block, true);
  return new Map(block.paths.map((path, index) => [path, {
    x: centre.x - w / 2 + (index % columns) * CELL_WIDTH + CELL_WIDTH / 2,
    y: centre.y - h / 2 + FRAME_TITLE + FRAME_PAD + Math.floor(index / columns) * CELL_HEIGHT + CELL_HEIGHT / 2,
  }]));
}

// The whole map: the middle of every block and the places of the files inside the open ones.
export function layoutBlocks(blocks, links, open) {
  const byKey = new Map(blocks.map((block) => [block.key, block]));
  const sizes = new Map(blocks.map((block) => [block.key, blockSize(block, open.has(block.key))]));
  const area = [...sizes.values()].reduce((sum, { w, h }) => sum + (w + GAP_X) * (h + GAP_Y), 0);
  const lineWidth = Math.max(...[...sizes.values()].map(({ w }) => w), Math.sqrt(area) * 1.7);
  const centres = new Map();
  const files = new Map();
  let top = 0;
  for (const row of blockRows(blocks, links)) {
    // Blocks of a row stand under the blocks that import them, so fewer arrows cross.
    const pull = (key) => {
      const above = links.filter((link) => link.to === key && centres.has(link.from));
      const total = above.reduce((sum, link) => sum + link.count, 0);
      return total ? above.reduce((sum, link) => sum + centres.get(link.from).x * link.count, 0) / total : 0;
    };
    const last = (key) => Number(byKey.get(key).testsOnly); // tests stay at the right end
    const ordered = [...row].sort((a, b) => last(a) - last(b) || pull(a) - pull(b));
    const lines = [[]];
    let width = 0;
    for (const key of ordered) {
      const { w } = sizes.get(key);
      if (width && width + GAP_X + w > lineWidth) { lines.push([]); width = 0; }
      width += (width ? GAP_X : 0) + w;
      lines.at(-1).push(key);
    }
    for (const line of lines) {
      let x = -(line.reduce((sum, key) => sum + sizes.get(key).w, 0) + GAP_X * (line.length - 1)) / 2;
      for (const key of line) {
        const { w, h } = sizes.get(key);
        const centre = { x: x + w / 2, y: top + h / 2 };
        centres.set(key, centre);
        if (open.has(key)) for (const [path, at] of blockFiles(byKey.get(key), centre)) files.set(path, at);
        x += w + GAP_X;
      }
      top += Math.max(...line.map((key) => sizes.get(key).h)) + GAP_Y;
    }
  }
  return { centres, files };
}

export function wrapText(text, width, maxLines) {
  const lines = [];
  const words = String(text).split(/\s+/).filter(Boolean).flatMap((word) => word.match(new RegExp(`.{1,${width}}`, 'gu')));
  for (const word of words) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + word.length <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = `${kept[maxLines - 1].slice(0, width - 1).replace(/[\s.,;:]+$/u, '')}…`;
  return kept;
}

const escapeXml = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

// A closed block as vector markup: title, what it is for and how many files it holds. It is put into the page over the
// graph, not painted on its canvas, so the letters stay sharp at every zoom. Who uses whom is shown by the arrows.
export function blockCard(block, { colors, number = 0, found = null }) {
  const { w, h } = CARD;
  const { surface, ink, muted, accent, line } = colors;
  const text = (x, y, value, { size = 13, weight = 400, fill = ink, anchor = 'start' } = {}) => (
    `<text x="${x}" y="${y}" font-family="system-ui, Segoe UI, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${escapeXml(value)}</text>`);
  const title = wrapText(block.title, number ? 26 : 30, 2);
  const about = wrapText(block.description, 39, title.length > 1 ? 3 : 4);
  const inset = number ? 46 : 16;
  const top = title.length > 1 ? 72 : 55;
  const parts = [
    // The colour of the role is a strip along the top edge; the rest of the card is quiet.
    `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="12" fill="${surface}"/>`,
    `<path d="M4 5.5A12 12 0 0 1 13 1H${w - 13}A12 12 0 0 1 ${w - 4} 5.5Z" fill="${accent}"/>`,
    `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="12" fill="none" stroke="${line}" stroke-width="1.5"/>`,
    ...title.map((value, index) => text(inset, 31 + index * 19, value, { size: 16, weight: 700 })),
    ...about.map((value, index) => text(16, top + index * 17, value, { fill: muted })),
    `<path d="M16 ${h - 33}H${w - 16}" stroke="${line}"/>`,
  ];
  if (number) parts.push(`<circle cx="26" cy="26" r="11" fill="${ink}"/>`, text(26, 30, number, { size: 12, weight: 700, fill: surface, anchor: 'middle' }));
  const count = block.paths.length;
  parts.push(text(16, h - 13, `${count} ${plural(count, 'файл', 'файла', 'файлов')}${found === null ? '' : ` · найдено: ${found}`}`, { weight: 700 }));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 ${w} ${h}">${parts.join('')}</svg>`;
}
