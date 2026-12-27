import assert from 'node:assert/strict';
import test from 'node:test';

import { dependencyLayers, layoutNumbers, readingOrder } from '../../codemap/static/dependency-layers.mjs';
import { badgeImage, bendsAsSegments, clonePositions, distanceToPolyline, folderLabel, positionOf, routeEdges } from '../../codemap/static/graph-layout.mjs';

const edge = (source, target, line = 1) => ({ source, target, lines: [line], names: ['x'], uses: [] });
const paths = [
  'src/app/__init__.py', 'src/app/__main__.py', 'src/app/analysis.py', 'src/app/report.py', 'src/app/parsers.py',
  'src/app/models.py', 'src/app/errors.py', 'tests/test_analysis.py', 'tests/test_cli.py', 'tests/test_parsers.py',
];
const edges = [
  edge('src/app/__main__.py', 'src/app/analysis.py', 5), edge('src/app/__main__.py', 'src/app/report.py', 6),
  edge('src/app/analysis.py', 'src/app/parsers.py'), edge('src/app/analysis.py', 'src/app/errors.py', 3),
  edge('src/app/report.py', 'src/app/parsers.py'), edge('src/app/parsers.py', 'src/app/models.py'),
  edge('src/app/parsers.py', 'src/app/errors.py', 3), edge('src/app/models.py', 'src/app/errors.py'),
  edge('tests/test_analysis.py', 'src/app/analysis.py'), edge('tests/test_cli.py', 'src/app/__main__.py'),
  edge('tests/test_parsers.py', 'src/app/parsers.py'), edge('tests/test_parsers.py', 'src/app/errors.py', 2),
];
const isTest = (path) => path.startsWith('tests/');

test('folder names of blocks are short', () => {
  assert.equal(folderLabel(''), 'корень проекта');
  assert.equal(folderLabel('a/b/c/d'), '…/c/d');
  assert.equal(folderLabel('src/app'), 'src/app');
});

test('arrows with right angles do not run through other blocks', () => {
  const layers = dependencyLayers(paths, edges);
  const boxes = new Map();
  layers.forEach((layer, row) => layer.forEach((path, column) => {
    boxes.set(path, { x: (column - (layer.length - 1) / 2) * 236, y: row * 108, w: 180, h: 56 });
  }));
  const routes = routeEdges(boxes, edges);
  assert.equal(routes.length, edges.length);
  for (const { index, start, end, bends } of routes) {
    const line = [start, ...bends, end];
    for (let i = 1; i < line.length; i += 1) {
      const a = line[i - 1];
      const b = line[i];
      assert.ok(a.x === b.x || a.y === b.y, `arrow ${index} has a slanted piece`);
      for (const [path, box] of boxes) {
        if (path === edges[index].source || path === edges[index].target) continue;
        const inside = Math.max(a.x, b.x) > box.x - box.w / 2 && Math.min(a.x, b.x) < box.x + box.w / 2
          && Math.max(a.y, b.y) > box.y - box.h / 2 && Math.min(a.y, b.y) < box.y + box.h / 2;
        assert.ok(!inside, `arrow ${index} runs through ${path}`);
      }
    }
  }
});

test('arrows that enter one side of a block are spread apart', () => {
  const boxes = new Map([
    ['a', { x: 0, y: 0, w: 160, h: 50 }], ['b', { x: 300, y: 0, w: 160, h: 50 }], ['c', { x: 150, y: 200, w: 160, h: 50 }],
  ]);
  const routes = routeEdges(boxes, [edge('a', 'c'), edge('b', 'c')]);
  assert.notEqual(routes[0].end.x, routes[1].end.x);
});

test('bends are described for Cytoscape as place and distance along the line', () => {
  const from = { x: 0, y: 0 };
  const to = { x: 100, y: 0 };
  const { weights, distances } = bendsAsSegments({ bends: [{ x: 25, y: 10 }, { x: 75, y: 10 }], from, to });
  assert.deepEqual(weights, [0.25, 0.75]);
  assert.deepEqual(distances, [10, 10]);
});

test('a click is measured against every piece of a broken line', () => {
  const line = [{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }];
  assert.equal(distanceToPolyline({ x: 3, y: 50 }, line), 3);
  assert.equal(distanceToPolyline({ x: 60, y: 96 }, line), 4);
  assert.ok(distanceToPolyline({ x: 60, y: 40 }, line) > 30);
});

test('the number badge is an image that carries the number', () => {
  const uri = badgeImage(7, '#111', '#fff');
  assert.ok(uri.startsWith('data:image/svg+xml'));
  assert.ok(decodeURIComponent(uri).includes('>7</text>'));
});

test('blocks standing one under the other are joined by a straight line, not by a small step', () => {
  const boxes = new Map([
    ['top', { x: 0, y: 0, w: 180, h: 56 }], ['low', { x: 20, y: 108, w: 180, h: 56 }], ['low2', { x: -30, y: 216, w: 180, h: 56 }],
  ]);
  const routes = routeEdges(boxes, [edge('top', 'low'), edge('top', 'low2')]);
  const first = routes.find((route) => route.index === 0);
  assert.deepEqual(first.bends, []);
  assert.equal(first.start.x, first.end.x);
});

test('no arrow of the sample project has a step shorter than a block width', () => {
  const layers = dependencyLayers(paths, edges);
  const boxes = new Map();
  layers.forEach((layer, row) => layer.forEach((path, column) => {
    boxes.set(path, { x: (column - (layer.length - 1) / 2) * 236, y: row * 108, w: 180, h: 56 });
  }));
  for (const { index, start, end, bends } of routeEdges(boxes, edges)) {
    const line = [start, ...bends, end];
    for (let i = 1; i < line.length; i += 1) {
      const sideways = Math.abs(line[i].x - line[i - 1].x);
      assert.ok(sideways === 0 || sideways > 40, `arrow ${index} has a small step of ${sideways}px`);
    }
  }
});

test('a view keeps its own copy of the positions, so moving a block cannot change another view', () => {
  const layers = new Map([['a.py', { x: 0, y: 0 }], ['b.py', { x: 236, y: 108 }]]);
  const free = clonePositions(layers);
  free.get('a.py').x = 900; // what a drag does to the object Cytoscape was given
  assert.deepEqual(layers.get('a.py'), { x: 0, y: 0 });

  const handedOver = positionOf(layers, 'b.py');
  handedOver.x = -5;
  handedOver.y = -5;
  assert.deepEqual(layers.get('b.py'), { x: 236, y: 108 });
});

test('arrows can be routed for any arrangement the person drags the blocks into', () => {
  let seed = 12345;
  const random = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  for (let round = 0; round < 300; round += 1) {
    // Blocks may overlap, stand in a column, be placed above the file that imports them or on the very same spot.
    const boxes = new Map(paths.map((path) => {
      const spot = round % 7 === 0 ? { x: 0, y: 0 } : { x: Math.round(random() * 900 - 450), y: Math.round(random() * 700 - 350) };
      return [path, { ...spot, w: 168, h: 52 }];
    }));
    const routes = routeEdges(boxes, edges);
    assert.equal(routes.length, edges.length);
    for (const route of routes) {
      const { weights, distances } = bendsAsSegments(route);
      for (const number of [route.start.x, route.start.y, route.end.x, route.end.y, ...weights, ...distances]) assert.ok(Number.isFinite(number), `round ${round}`);
    }
  }
});
