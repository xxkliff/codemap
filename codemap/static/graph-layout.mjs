// Pure helpers of the import graph: folder names, the number badge, arrow hit-testing and arrows with right angles.
// They know nothing about the page, so they can be tested without a browser.

export function folderLabel(folder) {
  if (!folder) return 'корень проекта';
  const parts = folder.split('/');
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : folder;
}

// Round badge with the reading number, drawn in a corner of a block.
// Every view owns its own copy of the block positions: Cytoscape keeps the objects it is given, so a shared one would be moved by a drag.
export const clonePositions = (positions) => new Map([...positions].map(([id, { x, y }]) => [id, { x, y }]));
export const positionOf = (positions, id) => {
  const { x, y } = positions.get(id);
  return { x: Math.round(x), y: Math.round(y) };
};

export function badgeImage(number, fill, ink, size = 22) {
  const text = String(number);
  const font = text.length > 2 ? 9 : text.length > 1 ? 11 : 12;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">`
    + `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2 - 1}" fill="${fill}" stroke="${ink}" stroke-width="1.5"/>`
    + `<text x="50%" y="50%" dy=".35em" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="${font}" fill="${ink}">${text}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const escapeXml = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&apos;');

const clipText = (text, maxChars) => (text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text);

// Minimal node-based editor card overlay: left category dot, monospace filename, UI subtitle, and quiet integrated index.
// Renders at `pixelScale` (dpr * zoom, clamped 1..4) so Chromium rasterizes crisp physical pixels instead of stretching a 1x bitmap.
export function nodeCardImage({ width, height, filename, subtitle, roleColor, ink, muted, number = 0, fontMono, fontSans, pixelScale = 1, showSubtitle = true }) {
  const scale = Math.max(0.5, Math.min(4, Number(pixelScale) || 1));
  const rasterW = Math.max(1, Math.round(width * scale));
  const rasterH = Math.max(1, Math.round(height * scale));
  const numText = number ? String(number) : '';
  const hasNum = numText.length > 0;
  const maxNameChars = Math.max(9, Math.floor((width - (hasNum ? 56 : 36)) / 8.2));
  const maxSubChars = Math.max(11, Math.floor((width - 36) / 6.7));
  const safeFile = escapeXml(clipText(filename, maxNameChars));
  const safeSub = showSubtitle ? escapeXml(clipText(subtitle, maxSubChars)) : '';
  const midY = Math.round(height / 2);
  const titleY = showSubtitle ? midY - 4 : midY + 5;
  const subY = midY + 16;
  const dotY = titleY - 4.5;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${rasterW}" height="${rasterH}" viewBox="0 0 ${width} ${height}">`
    + `<circle cx="15" cy="${dotY}" r="4" fill="${escapeXml(roleColor)}"/>`
    + `<text x="26" y="${titleY}" font-family="${escapeXml(fontMono)}" font-size="14" font-weight="500" fill="${escapeXml(ink)}">${safeFile}</text>`
    + (hasNum ? `<text x="${width - 12}" y="${titleY}" text-anchor="end" font-family="${escapeXml(fontMono)}" font-size="12" font-weight="400" fill="${escapeXml(muted)}" opacity="0.78">${escapeXml(numText)}</text>` : '')
    + (showSubtitle ? `<text x="26" y="${subY}" font-family="${escapeXml(fontSans)}" font-size="12.5" font-weight="400" fill="${escapeXml(muted)}">${safeSub}</text>` : '')
    + '</svg>';
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// Distance from a point to a broken line: arrows with right angles are not straight, so a click is measured against every piece.
export function distanceToPolyline(point, points) {
  let best = Infinity;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1];
    const b = points[index];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length)) : 0;
    best = Math.min(best, Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy)));
  }
  return best;
}

// ---- Arrows with right angles for the "Схема" view -------------------------------------------------------------

const PAD = 8;
const hits = (a, b, box) => {
  const left = box.x - box.w / 2 - PAD;
  const right = box.x + box.w / 2 + PAD;
  const top = box.y - box.h / 2 - PAD;
  const bottom = box.y + box.h / 2 + PAD;
  return Math.max(a.x, b.x) > left && Math.min(a.x, b.x) < right && Math.max(a.y, b.y) > top && Math.min(a.y, b.y) < bottom;
};

// Finds a way for every arrow that does not cross other blocks and does not lie on top of another arrow:
// straight down, an "L" that enters the side of the target, an "L" that leaves the side of the source,
// a "Z" through the free space between rows, or a detour along the edge of the picture.
// boxes: path -> { x, y, w, h } (centres). Returns, per arrow index, the bends and where the arrow touches the blocks.
export function routeEdges(boxes, edges) {
  const items = edges.map((edge, index) => ({ index, edge, from: boxes.get(edge.source), to: boxes.get(edge.target) }))
    .filter(({ from, to }) => from && to);
  const all = [...boxes.entries()];
  const blocked = (a, b, ...except) => all.some(([path, box]) => !except.includes(path) && hits(a, b, box));
  const outerRight = Math.max(...all.map(([, box]) => box.x + box.w / 2));
  const outerLeft = Math.min(...all.map(([, box]) => box.x - box.w / 2));
  // Vertical corridors an arrow may use to pass blocks: next to every block and along the edges of the picture.
  const corridors = [...new Set([outerLeft - 36, outerRight + 36, ...all.flatMap(([, box]) => [box.x - box.w / 2 - 24, box.x + box.w / 2 + 24])].map(Math.round))];
  const channelUse = new Map();

  // 1. Shape of every arrow.
  for (const item of items) {
    const { from, to, edge } = item;
    const down = to.y >= from.y ? 1 : -1;
    const nearS = from.y + down * from.h / 2;
    const nearT = to.y - down * to.h / 2;
    const dx = to.x - from.x;
    const exclude = [edge.source, edge.target];
    item.down = down;
    if (Math.abs(to.y - from.y) < 8) { item.shape = 'level'; item.startSide = dx > 0 ? 'right' : 'left'; item.endSide = dx > 0 ? 'left' : 'right'; continue; }
    if (Math.abs(dx) < 4 && !blocked({ x: from.x, y: nearS }, { x: to.x, y: nearT }, ...exclude)) { item.shape = 'straight'; item.startSide = down > 0 ? 'bottom' : 'top'; item.endSide = down > 0 ? 'top' : 'bottom'; continue; }
    const sideOfTarget = dx > 0 ? 'left' : 'right';
    if (Math.abs(dx) > to.w / 2 + 40
      && !blocked({ x: from.x, y: nearS }, { x: from.x, y: to.y }, ...exclude)
      && !blocked({ x: from.x, y: to.y }, { x: to.x + (dx > 0 ? -1 : 1) * to.w / 2, y: to.y }, ...exclude)) {
      item.shape = 'into-side'; item.startSide = down > 0 ? 'bottom' : 'top'; item.endSide = sideOfTarget; continue;
    }
    const sideOfSource = dx > 0 ? 'right' : 'left';
    if (Math.abs(dx) > from.w / 2 + 40
      && !blocked({ x: from.x + (dx > 0 ? 1 : -1) * from.w / 2, y: from.y }, { x: to.x, y: from.y }, ...exclude)
      && !blocked({ x: to.x, y: from.y }, { x: to.x, y: nearT }, ...exclude)) {
      item.shape = 'out-of-side'; item.startSide = sideOfSource; item.endSide = down > 0 ? 'top' : 'bottom'; continue;
    }
    item.startSide = down > 0 ? 'bottom' : 'top';
    item.endSide = down > 0 ? 'top' : 'bottom';
    item.shape = 'z';
  }

  // 2. Places on the sides of blocks: several arrows on one side are spread apart, ordered by where they come from.
  const slots = new Map();
  const slotKey = (path, side) => `${path}|${side}`;
  for (const item of items) {
    for (const [path, side, other] of [[item.edge.source, item.startSide, item.to], [item.edge.target, item.endSide, item.from]]) {
      const key = slotKey(path, side);
      if (!slots.has(key)) slots.set(key, []);
      slots.get(key).push({ item, end: path === item.edge.source && side === item.startSide ? 'start' : 'end', along: side === 'top' || side === 'bottom' ? other.x : other.y });
    }
  }
  for (const [key, list] of slots) {
    const [path, side] = key.split('|');
    const box = boxes.get(path);
    const length = side === 'top' || side === 'bottom' ? box.w : box.h;
    const step = Math.min(14, (length - 24) / Math.max(1, list.length));
    list.sort((a, b) => a.along - b.along);
    list.forEach((entry, order) => { entry.item[`${entry.end}Offset`] = (order - (list.length - 1) / 2) * step; });
  }
  const touch = (box, side, offset) => ({
    top: { x: box.x + offset, y: box.y - box.h / 2 }, bottom: { x: box.x + offset, y: box.y + box.h / 2 },
    left: { x: box.x - box.w / 2, y: box.y + offset }, right: { x: box.x + box.w / 2, y: box.y + offset },
  })[side];

  // 3. Bends. "Z" arrows get a lane of their own in the gap next to the block they end at.
  const lanes = new Map();
  const laneFor = (key, from, to) => {
    const used = lanes.get(key) ?? [];
    const low = Math.min(from, to);
    const high = Math.max(from, to);
    let lane = 0;
    while (used.some((entry) => entry.lane === lane && entry.high > low - 6 && entry.low < high + 6)) lane += 1;
    used.push({ lane, low, high });
    lanes.set(key, used);
    return lane;
  };
  const routes = new Map();
  for (const item of items.sort((a, b) => Math.abs(b.to.x - b.from.x) - Math.abs(a.to.x - a.from.x))) {
    const { from, to, edge, down } = item;
    const start = touch(from, item.startSide, item.startOffset ?? 0);
    const end = touch(to, item.endSide, item.endOffset ?? 0);
    let bends = [];
    // Two blocks that stand (almost) one under the other are joined by one straight vertical line, without a small step.
    let aligned = false;
    if (item.shape === 'z' || item.shape === 'straight') {
      const low = Math.max(from.x - from.w / 2 + 14, to.x - to.w / 2 + 14);
      const high = Math.min(from.x + from.w / 2 - 14, to.x + to.w / 2 - 14);
      if (low <= high) {
        const x = Math.min(high, Math.max(low, start.x));
        if (!blocked({ x, y: start.y }, { x, y: end.y }, edge.source, edge.target)) { start.x = x; end.x = x; aligned = true; }
      }
    }
    if (aligned) bends = [];
    else if (item.shape === 'into-side') bends = [{ x: start.x, y: end.y }];
    else if (item.shape === 'out-of-side') bends = [{ x: end.x, y: start.y }];
    else if (item.shape === 'z' || (item.shape === 'straight' && Math.abs(start.x - end.x) > 1)) {
      const exclude = [edge.source, edge.target];
      const lane = laneFor(`${to.y}`, start.x, end.x);
      const yTarget = end.y - down * (18 + lane * 8);
      const yMid = (start.y + end.y) / 2;
      const nearTarget = down > 0 ? Math.max(yTarget, start.y + 10) : Math.min(yTarget, start.y - 10);
      const viaTarget = [{ x: start.x, y: nearTarget }, { x: end.x, y: nearTarget }];
      if (!blocked(start, viaTarget[0], ...exclude) && !blocked(viaTarget[1], end, ...exclude) && !blocked(viaTarget[0], viaTarget[1], ...exclude)) bends = viaTarget;
      else {
        const ySource = start.y + down * (18 + laneFor(`${from.y}`, start.x, end.x) * 8);
        const viaSource = [{ x: start.x, y: ySource }, { x: end.x, y: ySource }];
        if (!blocked(viaSource[1], end, ...exclude) && !blocked(viaSource[0], viaSource[1], ...exclude)) bends = viaSource;
        else {
          // Detour: the nearest free corridor between blocks, so the arrow does not wander far from its own columns.
          const ySourceRun = ySource;
          let best = null;
          const nearest = [...corridors].sort((a, b) => Math.abs(a - start.x) + Math.abs(a - end.x) - Math.abs(b - start.x) - Math.abs(b - end.x));
          for (const candidate of nearest) {
            const used = channelUse.get(candidate) ?? 0;
            const x = candidate + (candidate > start.x ? 1 : -1) * used * 8;
            const a = { x: start.x, y: ySourceRun };
            const b = { x, y: ySourceRun };
            const c = { x, y: nearTarget };
            const d = { x: end.x, y: nearTarget };
            if (blocked(a, b, ...exclude) || blocked(b, c, ...exclude) || blocked(c, d, ...exclude)) continue;
            const cost = Math.abs(x - start.x) + Math.abs(x - end.x) + used * 20;
            if (!best || cost < best.cost) best = { cost, x, key: candidate };
            if (best && used === 0) break; // the nearest free corridor is the best one, no need to look further
          }
          if (best) {
            channelUse.set(best.key, (channelUse.get(best.key) ?? 0) + 1);
            bends = [{ x: start.x, y: ySourceRun }, { x: best.x, y: ySourceRun }, { x: best.x, y: nearTarget }, { x: end.x, y: nearTarget }];
          } else bends = viaTarget;
        }
      }
    }
    routes.set(edge, { bends, start, end, from, to });
  }
  return items.map(({ index, edge }) => ({ index, ...routes.get(edge) }));
}

// Cytoscape wants bends as a place along the line between the two blocks and a distance from it.
export function bendsAsSegments({ bends, from, to }, sign = 1) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  return {
    weights: bends.map((bend) => ((bend.x - from.x) * dx + (bend.y - from.y) * dy) / (length * length)),
    distances: bends.map((bend) => sign * ((bend.x - from.x) * -dy + (bend.y - from.y) * dx) / length),
  };
}
