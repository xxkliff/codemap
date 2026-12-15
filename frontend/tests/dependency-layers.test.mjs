import assert from 'node:assert/strict';
import test from 'node:test';
import { dependencyLayers } from '../../codemap/static/dependency-layers.mjs';

const edge = (source, target) => ({ source, target });

test('lays out each imported module below all of its importers', () => {
  const paths = ['main.py', 'api.py', 'cli.py', 'settings.py', 'shared.py'];
  const edges = [
    edge('main.py', 'api.py'), edge('main.py', 'cli.py'), edge('main.py', 'shared.py'),
    edge('api.py', 'settings.py'), edge('cli.py', 'settings.py'), edge('settings.py', 'shared.py'),
  ];

  assert.deepEqual(dependencyLayers(paths, edges), [
    ['main.py'], ['api.py', 'cli.py'], ['settings.py'], ['shared.py'],
  ]);
});

test('keeps cycles on the same layer and sorts independently of input order', () => {
  const paths = ['runner.py', 'cycle_a.py', 'cycle_b.py', 'leaf.py', 'isolated.py', 'self.py'];
  const edges = [
    edge('cycle_a.py', 'cycle_b.py'), edge('cycle_b.py', 'cycle_a.py'),
    edge('runner.py', 'cycle_a.py'), edge('cycle_b.py', 'leaf.py'), edge('self.py', 'self.py'),
  ];
  const expected = [
    ['isolated.py', 'runner.py', 'self.py'], ['cycle_a.py', 'cycle_b.py'], ['leaf.py'],
  ];

  assert.deepEqual(dependencyLayers(paths, edges), expected);
  assert.deepEqual(dependencyLayers(paths.toReversed(), edges.toReversed()), expected);
});

test('preserves standalone files and accepts an empty graph', () => {
  assert.deepEqual(dependencyLayers(['b.py', 'a.py'], []), [['a.py', 'b.py']]);
  assert.deepEqual(dependencyLayers([], []), []);
});

test('loadOrder puts dependencies first, follows import lines, and survives cycles', async () => {
  const { loadOrder } = await import('../../codemap/static/dependency-layers.mjs');
  const edges = [
    { source: 'main.py', target: 'report.py', lines: [3] },
    { source: 'main.py', target: 'parsers.py', lines: [1] },
    { source: 'parsers.py', target: 'errors.py', lines: [2] },
    { source: 'report.py', target: 'parsers.py', lines: [1] },
    { source: 'errors.py', target: 'parsers.py', lines: [1] },
  ];
  assert.deepEqual(loadOrder('main.py', edges), ['errors.py', 'parsers.py', 'report.py', 'main.py']);
  assert.deepEqual(loadOrder('alone.py', edges), ['alone.py']);
});

test('fileRole and plural give human categories and Russian word forms', async () => {
  const { fileRole, plural } = await import('../../codemap/static/dependency-layers.mjs');
  assert.equal(fileRole('tests/test_cli.py', 0, 2), 'test');
  assert.equal(fileRole('src/app/__main__.py', 0, 3), 'entry');
  assert.equal(fileRole('src/app/errors.py', 4, 0), 'errors');
  assert.equal(fileRole('src/app/report.py', 1, 2), 'output');
  assert.equal(fileRole('src/app/settings.py', 3, 0), 'config');
  assert.equal(fileRole('src/app/shared.py', 4, 0), 'base');
  assert.equal(fileRole('src/app/parsers.py', 2, 2), 'middle');
  assert.equal(fileRole('src/app/__init__.py', 0, 0), 'alone');
  const files = (n) => plural(n, 'файл', 'файла', 'файлов');
  assert.deepEqual([1, 2, 5, 11, 12, 21, 22, 25].map(files),
    ['файл', 'файла', 'файлов', 'файлов', 'файлов', 'файл', 'файла', 'файлов']);
});

test('splitter sizes are clamped to the allowed range and follow the drag direction', async () => {
  const { clampSize, draggedSize } = await import('../../codemap/static/splitter.mjs');
  assert.equal(clampSize(50, 100, 400), 100);
  assert.equal(clampSize(900, 100, 400), 400);
  assert.equal(clampSize(250.4, 100, 400), 250);
  assert.equal(clampSize(50, 300, 200), 300);
  const range = { minimum: 100, maximum: 400 };
  assert.equal(draggedSize({ start: 200, delta: 60, sign: 1, ...range }), 260);
  assert.equal(draggedSize({ start: 200, delta: 60, sign: -1, ...range }), 140);
  assert.equal(draggedSize({ start: 200, delta: -500, sign: 1, ...range }), 100);
});

test('resolveSize folds the panel below half of the minimum and otherwise clamps', async () => {
  const { resolveSize } = await import('../../codemap/static/splitter.mjs');
  assert.deepEqual(resolveSize(10, 160, 400), { collapsed: true });
  assert.deepEqual(resolveSize(79, 160, 400), { collapsed: true });
  assert.deepEqual(resolveSize(80, 160, 400), { collapsed: false, size: 160 });
  assert.deepEqual(resolveSize(300, 160, 400), { collapsed: false, size: 300 });
  assert.deepEqual(resolveSize(900, 160, 400), { collapsed: false, size: 400 });
});
