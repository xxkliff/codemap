import { dependencyLayerGroups } from './dependency-layers.mjs';

function neighborsOf(paths, edges) {
  const neighbors = new Map(paths.map((path) => [path, new Set()]));
  for (const { source, target } of edges) {
    neighbors.get(source)?.add(target);
    neighbors.get(target)?.add(source);
  }
  return neighbors;
}

export function importScope(paths, edges, selected, depth) {
  const known = new Set(paths);
  if (!known.has(selected) || depth === 'all') return { paths, edges };

  const neighbors = neighborsOf(paths, edges);
  const included = new Set([selected]);
  let frontier = [selected];
  for (let hop = 0; hop < depth && frontier.length; hop += 1) {
    const next = [];
    for (const path of frontier) {
      for (const neighbor of neighbors.get(path)) {
        if (!known.has(neighbor) || included.has(neighbor)) continue;
        included.add(neighbor);
        next.push(neighbor);
      }
    }
    frontier = next;
  }
  return {
    paths: paths.filter((path) => included.has(path)),
    edges: edges.filter(({ source, target }) => included.has(source) && included.has(target)),
  };
}

const columnGap = 244;
const rowGap = 128;

function positionRow(positions, row, rowIndex) {
  const offset = (row.length - 1) / 2;
  row.forEach((path, column) => positions.set(path, {
    x: (column - offset) * columnGap,
    y: rowIndex * rowGap,
  }));
}

export function layoutImports(paths, edges) {
  const neighbors = neighborsOf(paths, edges);
  const linked = paths.filter((path) => neighbors.get(path).size);
  const isolated = paths.filter((path) => !neighbors.get(path).size).sort();
  const layers = dependencyLayerGroups(linked, edges);
  const positions = new Map();
  layers.forEach((layer, row) => positionRow(positions, layer.flat(), row));

  // Alternate between importer and dependency layers, keeping each cycle together.
  function orderLayer(row, direction) {
    const layer = layers[row];
    const score = new Map();
    for (const group of layer) {
      let sum = 0;
      let count = 0;
      for (const path of group) {
        for (const neighbor of neighbors.get(path)) {
          const position = positions.get(neighbor);
          if (!position || Math.sign(row * rowGap - position.y) !== direction) continue;
          sum += position.x;
          count += 1;
        }
      }
      score.set(group, count ? sum / count : positions.get(group[0]).x);
    }
    layer.sort((a, b) => score.get(a) - score.get(b));
    positionRow(positions, layer.flat(), row);
  }

  for (let pass = 0; pass < 2; pass += 1) {
    for (let row = 1; row < layers.length; row += 1) orderLayer(row, 1);
    for (let row = layers.length - 2; row >= 0; row -= 1) orderLayer(row, -1);
  }

  const columns = Math.ceil(Math.sqrt(isolated.length * .65));
  for (let i = 0; i < isolated.length; i += columns) {
    positionRow(positions, isolated.slice(i, i + columns), layers.length + i / columns);
  }
  return positions;
}

function segmentRoute(from, to, points) {
  // Cytoscape locates each bend by its projection onto the edge and its perpendicular offset.
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  return {
    weights: points.map(({ x, y }) => ((x - from.x) * dx + (y - from.y) * dy) / length ** 2),
    distances: points.map(({ x, y }) => ((y - from.y) * dx - (x - from.x) * dy) / length),
  };
}

function freeColumn(x, blockers) {
  const intervals = [];
  for (const { left, right } of blockers.toSorted((a, b) => a.left - b.left)) {
    const last = intervals.at(-1);
    if (last && left <= last.right) last.right = Math.max(last.right, right);
    else intervals.push({ left, right });
  }
  const blocker = intervals.find(({ left, right }) => left <= x && x <= right);
  if (!blocker) return x;
  return x - blocker.left < blocker.right - x ? blocker.left - 4 : blocker.right + 4;
}

export function routeImports(positions, edges, sizeOf) {
  const rows = new Map();
  for (const [path, { x, y }] of positions) {
    const { width, height } = sizeOf(path);
    const halfWidth = width / 2 + 14;
    if (!rows.has(y)) rows.set(y, []);
    rows.get(y).push({ x, y, left: x - halfWidth, right: x + halfWidth, halfHeight: height / 2 + 6 });
  }

  const routes = new Map();
  for (const edge of edges) {
    const from = positions.get(edge.source);
    const to = positions.get(edge.target);
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const direction = Math.sign(dy);
    if (!dy && Math.abs(dx) > columnGap) {
      const side = Math.sign(dx);
      const y = from.y - side * rowGap / 2;
      routes.set(edge, segmentRoute(from, to, [
        { x: from.x + side * 52, y }, { x: to.x - side * 52, y },
      ]));
    } else if (Math.abs(dy) > rowGap) {
      const blockers = [];
      for (let y = from.y + direction * rowGap; y !== to.y; y += direction * rowGap) {
        blockers.push(...(rows.get(y) ?? []));
      }
      const crossesNode = blockers.some(({ y, left, right, halfHeight }) => {
        const x = from.x + dx * (y - from.y) / dy;
        const horizontalReach = Math.abs(dx * halfHeight / dy);
        return x + horizontalReach >= left && x - horizontalReach <= right;
      });
      if (!crossesNode) continue;
      const lane = freeColumn((from.x + to.x) / 2, blockers);
      const nudge = (x) => Math.max(-48, Math.min(48, (lane - x) / 2));
      routes.set(edge, segmentRoute(from, to, [
        { x: from.x + nudge(from.x), y: from.y + direction * 46 },
        { x: lane, y: from.y + direction * rowGap / 2 },
        { x: lane, y: to.y - direction * rowGap / 2 },
        { x: to.x + nudge(to.x), y: to.y - direction * 46 },
      ]));
    }
  }
  return routes;
}
