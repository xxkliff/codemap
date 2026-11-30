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

const vertical = { across: 244, along: 128 };
const horizontal = { across: 108, along: 272 };

function screenPoint({ x, y }, direction) {
  return direction === 'horizontal' ? { x: y, y: x } : { x, y };
}

function directory(path) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')));
}

function breadthFirst(start, neighbors) {
  const distances = new Map([[start, 0]]);
  const queue = [start];
  for (const path of queue) {
    for (const neighbor of neighbors.get(path)) {
      if (distances.has(neighbor)) continue;
      distances.set(neighbor, distances.get(path) + 1);
      queue.push(neighbor);
    }
  }
  return distances;
}

function ranksAround(focus, paths, edges, neighbors) {
  const incoming = new Map(paths.map((path) => [path, new Set()]));
  const outgoing = new Map(paths.map((path) => [path, new Set()]));
  for (const { source, target } of edges) {
    incoming.get(target).add(source);
    outgoing.get(source).add(target);
  }
  const above = breadthFirst(focus, incoming);
  const below = breadthFirst(focus, outgoing);
  const ranks = new Map();
  for (const path of paths) {
    if (above.has(path)) ranks.set(path, below.has(path) ? 0 : -above.get(path));
    else if (below.has(path)) ranks.set(path, below.get(path));
  }

  // Files reached through a mix of incoming and outgoing edges follow their nearest ranked neighbor.
  const queue = [...ranks.keys()].sort((a, b) => Math.abs(ranks.get(a)) - Math.abs(ranks.get(b)));
  for (const path of queue) {
    const rank = ranks.get(path);
    for (const neighbor of [...neighbors.get(path)].sort()) {
      if (ranks.has(neighbor)) continue;
      const offset = incoming.get(path).has(neighbor) ? -1 : 1;
      const nextRank = rank + offset;
      ranks.set(neighbor, nextRank === 0 ? Math.sign(rank) : nextRank);
      queue.push(neighbor);
    }
  }
  return ranks;
}

function assignLayers(paths, edges, neighbors, focus) {
  const layers = dependencyLayerGroups(paths, edges);
  if (!focus) return new Map(layers.map((groups, rank) => [rank, groups]));

  const ranks = ranksAround(focus, paths, edges, neighbors);
  const ranked = new Map();
  for (const group of layers.flat()) {
    const membersByRank = new Map();
    for (const path of group) {
      const rank = ranks.get(path);
      if (!membersByRank.has(rank)) membersByRank.set(rank, []);
      membersByRank.get(rank).push(path);
    }
    for (const [rank, members] of membersByRank) {
      if (!ranked.has(rank)) ranked.set(rank, []);
      ranked.get(rank).push(members);
    }
  }
  return new Map([...ranked].sort(([a], [b]) => a - b));
}

function directoryGroups(groups) {
  const directories = new Map();
  for (const path of groups.flat()) {
    const folder = directory(path);
    if (!directories.has(folder)) directories.set(folder, []);
    directories.get(folder).push(path);
  }
  return [...directories.keys()].sort().map((folder) => directories.get(folder));
}

function orderLayers(layers, neighbors, groupByDirectory) {
  const cross = new Map();
  const rankOf = new Map();
  const rows = [...layers];
  function markRow(rank, groups) {
    const paths = groups.flat();
    paths.forEach((path, index) => {
      cross.set(path, index - (paths.length - 1) / 2);
      rankOf.set(path, rank);
    });
  }
  for (const [rank, groups] of rows) markRow(rank, groups);

  // Alternating sweeps align nodes to their neighbors in the already ordered ranks.
  function orderRow([rank, groups], direction) {
    const scores = new Map();
    for (const group of groups) {
      let sum = 0;
      let count = 0;
      for (const path of group) {
        for (const neighbor of neighbors.get(path)) {
          if (Math.sign(rank - rankOf.get(neighbor)) !== direction) continue;
          sum += cross.get(neighbor);
          count += 1;
        }
      }
      scores.set(group, count ? sum / count : cross.get(group[0]));
    }
    groups.sort((a, b) => scores.get(a) - scores.get(b));
    if (groupByDirectory) layers.set(rank, directoryGroups(groups));
    markRow(rank, layers.get(rank));
  }

  for (let pass = 0; pass < 2; pass += 1) {
    for (const row of rows.slice(1)) orderRow(row, 1);
    for (const row of rows.slice(0, -1).reverse()) orderRow(row, -1);
  }
  if (groupByDirectory) {
    for (const [rank, groups] of layers) layers.set(rank, directoryGroups(groups));
  }
}

function directorySlots(layers, capacity) {
  const widths = new Map();
  for (const groups of layers.values()) {
    for (const paths of groups) {
      const folder = directory(paths[0]);
      widths.set(folder, Math.max(paths.length, widths.get(folder) ?? 0));
    }
  }
  const span = [...widths.values()].reduce((sum, width) => sum + width, 0) + Math.max(0, widths.size - 1) / 3;
  if (span > capacity) return null;

  const slots = new Map();
  let left = -span / 2;
  for (const folder of [...widths.keys()].sort()) {
    const width = widths.get(folder);
    slots.set(folder, left + width / 2);
    left += width + 1 / 3;
  }
  return slots;
}

function wrapLayer(groups, capacity, splitGroups) {
  const rows = [[]];
  for (const group of groups) {
    const step = splitGroups ? capacity : group.length;
    for (let i = 0; i < group.length; i += step) {
      const paths = group.slice(i, i + step);
      if (rows.at(-1).length && rows.at(-1).length + paths.length > capacity) rows.push([]);
      rows.at(-1).push(...paths);
    }
  }
  return rows;
}

function positionRow(positions, paths, rank, spacing, center = 0) {
  const offset = (paths.length - 1) / 2 - center;
  paths.forEach((path, column) => positions.set(path, {
    x: (column - offset) * spacing.across,
    y: rank * spacing.along,
  }));
}

function placeComponent(paths, edges, neighbors, options) {
  const { spacing, focus, groupByDirectory, capacity } = options;
  const layers = assignLayers(paths, edges, neighbors, focus);
  orderLayers(layers, neighbors, groupByDirectory);
  const positions = new Map();
  const slots = groupByDirectory ? directorySlots(layers, capacity) : null;
  let above = 0;
  let below = -1;
  const order = [...layers.keys()].sort((a, b) => Math.abs(a) - Math.abs(b));
  for (const rank of order) {
    const groups = layers.get(rank);
    const keepsSingleRow = Boolean(slots || (rank === 0 && focus));
    const strips = keepsSingleRow ? [groups.flat()] : wrapLayer(groups, capacity, groupByDirectory);
    for (const paths of rank < 0 ? [...strips].reverse() : strips) {
      const row = rank < 0 ? --above : ++below;
      if (slots) {
        for (const group of groups) positionRow(positions, group, row, spacing, slots.get(directory(group[0])));
      } else {
        positionRow(positions, paths, row, spacing);
      }
    }
  }
  if (focus) {
    const { x } = positions.get(focus);
    for (const point of positions.values()) point.x -= x;
  }
  return positions;
}

function connectedComponents(paths, edges, neighbors) {
  const components = [];
  const componentOf = new Map();
  for (const path of paths) {
    if (componentOf.has(path)) continue;
    const related = [...breadthFirst(path, neighbors).keys()].sort();
    const component = { paths: related, edges: [] };
    for (const member of related) componentOf.set(member, component);
    components.push(component);
  }
  for (const edge of edges) componentOf.get(edge.source).edges.push(edge);
  return components;
}

function measure(positions, spacing) {
  const points = [...positions.values()];
  const left = Math.min(...points.map(({ x }) => x));
  const top = Math.min(...points.map(({ y }) => y));
  const width = Math.max(...points.map(({ x }) => x)) - left + spacing.across;
  const height = Math.max(...points.map(({ y }) => y)) - top + spacing.along;
  return { left, top, width, height, positions };
}

function packComponents(positions, components, spacing, crossLimit, top) {
  const gap = spacing.across / 3;
  const shelves = [];
  let shelf = { width: 0, height: 0, blocks: [] };
  for (const block of components) {
    if (shelf.blocks.length && shelf.width + gap + block.width > crossLimit) {
      shelves.push(shelf);
      shelf = { width: 0, height: 0, blocks: [] };
    }
    shelf.width += block.width + (shelf.blocks.length ? gap : 0);
    shelf.height = Math.max(shelf.height, block.height);
    shelf.blocks.push(block);
  }
  if (shelf.blocks.length) shelves.push(shelf);

  for (const { width, height, blocks } of shelves) {
    let left = -width / 2;
    for (const block of blocks) {
      for (const [path, point] of block.positions) {
        positions.set(path, {
          x: point.x - block.left + left + spacing.across / 2,
          y: point.y - block.top + top,
        });
      }
      left += block.width + gap;
    }
    top += height + spacing.along / 2;
  }
  return top;
}

export function layoutImports(paths, edges, {
  focus, direction = 'vertical', groupByDirectory = false, viewportWidth, viewportHeight,
} = {}) {
  const spacing = direction === 'horizontal' ? horizontal : vertical;
  const viewportAcross = (direction === 'horizontal' ? viewportHeight : viewportWidth) || 800;
  const viewportAlong = (direction === 'horizontal' ? viewportWidth : viewportHeight) || 640;
  const compact = Boolean(focus || groupByDirectory || viewportWidth || viewportHeight || direction === 'horizontal');
  const neighbors = neighborsOf(paths, edges);
  const linked = paths.filter((path) => neighbors.get(path).size || path === focus).sort();
  const isolated = paths.filter((path) => !neighbors.get(path).size && path !== focus).sort();
  const components = compact ? connectedComponents(linked, edges, neighbors) : [{ paths: linked, edges }];
  const positions = new Map();
  const blocks = [];
  let top = 0;

  for (const component of components) {
    if (!component.paths.length) continue;
    const currentFocus = component.paths.includes(focus) ? focus : undefined;
    const areaColumns = Math.ceil(Math.sqrt(component.paths.length * viewportAcross * spacing.along / (viewportAlong * spacing.across)));
    const viewportColumns = Math.max(2, Math.floor(viewportAcross / spacing.across));
    const capacity = compact ? Math.max(areaColumns, viewportColumns) : Infinity;
    const points = placeComponent(component.paths, component.edges, neighbors, { spacing, focus: currentFocus, groupByDirectory, capacity });
    if (currentFocus || !compact) {
      for (const [path, point] of points) positions.set(path, point);
      top = Math.max(...[...points.values()].map(({ y }) => y)) + spacing.along;
    } else {
      blocks.push(measure(points, spacing));
    }
  }

  if (blocks.length) {
    blocks.sort((a, b) => b.height - a.height || b.width - a.width);
    const area = blocks.reduce((sum, { width, height }) => sum + width * height, 0);
    const width = Math.max(viewportAcross, ...blocks.map((block) => block.width), Math.sqrt(area * viewportAcross / viewportAlong));
    top = packComponents(positions, blocks, spacing, width, top);
  }

  const columns = compact
    ? Math.max(1, Math.ceil(Math.sqrt(isolated.length * viewportAcross * spacing.along / (viewportAlong * spacing.across))))
    : Math.ceil(Math.sqrt(isolated.length * .65));
  const files = groupByDirectory ? directoryGroups(isolated.map((path) => [path])).flat() : isolated;
  for (let i = 0; i < files.length; i += columns) {
    positionRow(positions, files.slice(i, i + columns), top / spacing.along + i / columns, spacing);
  }

  return new Map([...positions].map(([path, point]) => [path, screenPoint(point, direction)]));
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

export function routeImports(positions, edges, sizeOf, { direction = 'vertical' } = {}) {
  const spacing = direction === 'horizontal' ? horizontal : vertical;
  const oriented = new Map([...positions].map(([path, point]) => [path, screenPoint(point, direction)]));
  const rows = new Map();
  for (const [path, { x, y }] of oriented) {
    const size = sizeOf(path);
    const { x: width, y: height } = screenPoint({ x: size.width, y: size.height }, direction);
    const halfWidth = width / 2 + 14;
    if (!rows.has(y)) rows.set(y, []);
    rows.get(y).push({ x, y, left: x - halfWidth, right: x + halfWidth, halfHeight: height / 2 + 6 });
  }
  const ranked = [...rows.keys()].sort((a, b) => a - b);
  const rowIndex = new Map(ranked.map((y, index) => [y, index]));

  const routes = new Map();
  for (const edge of edges) {
    const from = oriented.get(edge.source);
    const to = oriented.get(edge.target);
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const flow = Math.sign(dy);
    const addRoute = (points) => routes.set(edge, segmentRoute(
      positions.get(edge.source), positions.get(edge.target), points.map((point) => screenPoint(point, direction)),
    ));
    if (!dy && Math.abs(dx) > spacing.across) {
      const [left, right] = [Math.min(from.x, to.x), Math.max(from.x, to.x)];
      if (!rows.get(from.y).some(({ x }) => left < x && x < right)) continue;
      const side = Math.sign(dx);
      const y = from.y - side * spacing.along / 2;
      const offset = side * Math.min(52, spacing.across / 3);
      addRoute([{ x: from.x + offset, y }, { x: to.x - offset, y }]);
    } else if (Math.abs(dy) > spacing.along) {
      const blockers = [];
      const first = rowIndex.get(Math.min(from.y, to.y));
      const last = rowIndex.get(Math.max(from.y, to.y));
      for (let index = first + 1; index < last; index += 1) {
        blockers.push(...rows.get(ranked[index]));
      }
      const crossesNode = blockers.some(({ y, left, right, halfHeight }) => {
        const x = from.x + dx * (y - from.y) / dy;
        const horizontalReach = Math.abs(dx * halfHeight / dy);
        return x + horizontalReach >= left && x - horizontalReach <= right;
      });
      if (!crossesNode) continue;
      const lane = freeColumn((from.x + to.x) / 2, blockers);
      const offset = Math.min(48, spacing.across / 3);
      const nudge = (x) => Math.max(-offset, Math.min(offset, (lane - x) / 2));
      const bend = flow * spacing.along / 2;
      const approach = flow * (spacing.along / 2 - 18);
      addRoute([
        { x: from.x + nudge(from.x), y: from.y + approach },
        { x: lane, y: from.y + bend },
        { x: lane, y: to.y - bend },
        { x: to.x + nudge(to.x), y: to.y - approach },
      ]);
    }
  }
  return routes;
}
