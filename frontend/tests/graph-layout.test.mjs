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
