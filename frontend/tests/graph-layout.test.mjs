import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { importScope, layoutImports, routeImports } from '../../codemap/static/graph-layout.mjs';

test('the graph bundle loads independently of separately cached modules', async () => {
  const bundle = await readFile(new URL('../../codemap/static/import-graph.mjs', import.meta.url));
  const { renderImportGraph } = await import(`data:text/javascript;base64,${bundle.toString('base64')}`);
  assert.equal(typeof renderImportGraph, 'function');
});

const edge = (source, target) => ({ source, target });

test('focused graph includes both import directions through the selected depth', () => {
  const paths = ['entry', 'selected', 'dependency', 'utility', 'base', 'far', 'isolated'];
  const edges = [
    edge('entry', 'selected'), edge('selected', 'dependency'), edge('dependency', 'entry'),
    edge('dependency', 'utility'), edge('utility', 'base'), edge('base', 'far'),
  ];

  assert.deepEqual(importScope(paths, edges, 'selected', 1), {
    paths: paths.slice(0, 3),
    edges: edges.slice(0, 3),
  });
  assert.deepEqual(importScope(paths, edges, 'selected', 2), {
    paths: paths.slice(0, 4),
    edges: edges.slice(0, 4),
  });
  assert.deepEqual(importScope(paths, edges, 'selected', 3), {
    paths: paths.slice(0, 5),
    edges: edges.slice(0, 5),
  });
  assert.deepEqual(importScope(paths, edges, 'isolated', 1), { paths: ['isolated'], edges: [] });
  assert.deepEqual(importScope(paths, edges, 'selected', 'all'), { paths, edges });
  assert.deepEqual(importScope(paths, edges, 'README.md', 1), { paths, edges });
});

test('layer positions separate imports vertically and reorder crossings horizontally', () => {
  const paths = ['a', 'b', 'c', 'd'];
  const edges = [edge('a', 'd'), edge('b', 'c')];
  const positions = layoutImports(paths, edges);
  const [a, b, c, d] = paths.map((path) => positions.get(path));

  assert.equal(a.y, b.y);
  assert.equal(c.y, d.y);
  assert.ok(a.y < c.y);
  assert.equal(a.x, d.x);
  assert.equal(b.x, c.x);
  assert.notEqual(a.x, b.x);
  assert.deepEqual(positions, layoutImports(paths.toReversed(), edges.toReversed()));
});

test('cycles share a layer and disconnected files get a compact grid', () => {
  const paths = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
  const positions = layoutImports(paths, [edge('a', 'b'), edge('b', 'a'), edge('b', 'c')]);
  assert.equal(positions.get('a').y, positions.get('b').y);
  assert.notEqual(positions.get('a').x, positions.get('b').x);
  assert.ok(positions.get('c').y > positions.get('b').y);
  assert.ok(positions.get('d').y > positions.get('c').y);
  assert.ok(positions.get('j').y > positions.get('d').y);
  assert.equal(new Set([...positions.values()].map(({ x, y }) => `${x},${y}`)).size, paths.length);
});

test('direct import across an intermediate file gets a separate visible route', () => {
  const paths = ['test_tray.py', 'launcher.py', 'tray.py'];
  const [testPath, launcher, tray] = paths;
  const edges = [edge(testPath, launcher), edge(launcher, tray), edge(testPath, tray)];
  const positions = layoutImports(paths, edges);
  const routes = routeImports(positions, edges, () => ({ width: 200, height: 50 }));

  assert.deepEqual([...routes.keys()], [edges[2]]);
  const { weights, distances } = routes.get(edges[2]);
  assert.equal(weights.length, 4);
  assert.ok(weights.every((weight, index) => index === 0 || weight > weights[index - 1]));
  assert.ok(Math.abs(distances[1]) > 114);
  assert.equal(distances[1], distances[2]);
  assert.ok(Math.abs(distances[3]) > 30);
});

test('a long edge within a cycle row goes around the nodes in between', () => {
  const paths = ['a', 'b', 'c'];
  const edges = [edge('a', 'b'), edge('b', 'c'), edge('c', 'a'), edge('a', 'c')];
  const positions = layoutImports(paths, edges);
  const routes = routeImports(positions, edges, () => ({ width: 200, height: 50 }));

  assert.deepEqual([...routes.keys()], edges.slice(2));
  for (const { distances } of routes.values()) {
    assert.equal(distances.length, 2);
    assert.ok(distances.every((distance) => Math.abs(distance) > 50));
  }
});

test('focus keeps transitive importers above and dependencies below the selected file', () => {
  const paths = ['entry', 'importer', 'focus', 'cycle', 'dependency', 'leaf', 'sibling'];
  const edges = [
    edge('entry', 'importer'), edge('importer', 'focus'), edge('focus', 'dependency'),
    edge('dependency', 'leaf'), edge('sibling', 'dependency'), edge('focus', 'cycle'), edge('cycle', 'focus'),
  ];
  const options = { focus: 'focus', viewportWidth: 700, viewportHeight: 500 };
  const vertical = layoutImports(paths, edges, options);

  assert.deepEqual(vertical.get('focus'), { x: 0, y: 0 });
  assert.equal(vertical.get('cycle').y, 0);
  assert.notEqual(vertical.get('cycle').x, 0);
  assert.ok(vertical.get('entry').y < vertical.get('importer').y);
  assert.ok(vertical.get('importer').y < 0);
  assert.ok(vertical.get('dependency').y > 0);
  assert.ok(vertical.get('leaf').y > vertical.get('dependency').y);
  assert.notDeepEqual(vertical.get('sibling'), vertical.get('dependency'));
  assert.deepEqual(vertical, layoutImports(paths.toReversed(), edges.toReversed(), options));

  const horizontal = layoutImports(paths, edges, { ...options, direction: 'horizontal' });
  assert.deepEqual(horizontal.get('focus'), { x: 0, y: 0 });
  assert.ok(horizontal.get('entry').x < horizontal.get('importer').x);
  assert.ok(horizontal.get('importer').x < 0);
  assert.ok(horizontal.get('dependency').x > 0);
  assert.ok(horizontal.get('leaf').x > horizontal.get('dependency').x);
});

test('horizontal routing detours along the physical short edge of intermediate nodes', () => {
  const paths = ['entry', 'through', 'dependency'];
  const edges = [edge('entry', 'through'), edge('through', 'dependency'), edge('entry', 'dependency')];
  const direction = 'horizontal';
  const positions = layoutImports(paths, edges, { direction });
  const routes = routeImports(positions, edges, () => ({ width: 204, height: 58 }), { direction });
  assert.deepEqual([...routes.keys()], [edges[2]]);
  const { distances, weights } = routes.get(edges[2]);
  assert.equal(distances.length, 4);
  assert.ok(Math.abs(distances[1]) >= 43);
  assert.equal(distances[1], distances[2]);
  assert.ok(weights.every((weight, index) => index === 0 || weight > weights[index - 1]));
});

test('directory grouping aligns files in each directory across import ranks', () => {
  const paths = ['src/core/main.py', 'src/core/worker.py', 'src/io/read.py', 'src/io/cache.py'];
  const [main, worker, read, cache] = paths;
  const edges = [edge(main, worker), edge(main, read), edge(read, cache)];
  const positions = layoutImports(paths, edges, { groupByDirectory: true, viewportWidth: 800, viewportHeight: 600 });

  assert.equal(positions.get(main).x, positions.get(worker).x);
  assert.equal(positions.get(read).x, positions.get(cache).x);
  assert.ok(Math.abs(positions.get(main).x - positions.get(read).x) > 204);
  assert.ok(positions.get(read).y < positions.get(cache).y);
});

test('overview wraps wide ranks and packs unrelated branches without overlapping file cards', () => {
  const leaves = Array.from({ length: 36 }, (_, index) => `lib/a${index}.py`);
  const entries = Array.from({ length: 18 }, (_, index) => `tools/task${index}.py`);
  const modules = entries.map((path) => path.replace('tools', 'services'));
  const paths = ['main.py', ...leaves, ...entries, ...modules];
  const edges = [...leaves.map((path) => edge('main.py', path)),
    ...entries.map((path, index) => edge(path, modules[index]))];
  const positions = layoutImports(paths, edges, { viewportWidth: 640, viewportHeight: 600 });
  const all = [...positions.values()];
  const width = Math.max(...all.map(({ x }) => x)) - Math.min(...all.map(({ x }) => x));

  assert.equal(positions.size, paths.length);
  assert.ok(width < 6 * 244);
  assert.ok(new Set(leaves.map((path) => positions.get(path).y)).size > 1);
  for (const { source, target } of edges) assert.ok(positions.get(source).y < positions.get(target).y);
  for (const [index, a] of all.entries()) {
    for (const b of all.slice(index + 1)) assert.ok(Math.abs(a.x - b.x) >= 204 || Math.abs(a.y - b.y) >= 58);
  }
});
