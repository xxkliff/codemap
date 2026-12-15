import assert from 'node:assert/strict';
import test from 'node:test';

import { dependencyLayers, impactOf, layoutNumbers, readingOrder } from '../../codemap/static/dependency-layers.mjs';

const edge = (source, target, line = 1) => ({ source, target, lines: [line] });

test('reading starts at the entry file and follows imports in line order', () => {
  const paths = ['pkg/__main__.py', 'pkg/cli.py', 'pkg/parsers.py', 'pkg/report.py', 'pkg/models.py', 'tests/test_cli.py'];
  const edges = [
    edge('pkg/__main__.py', 'pkg/cli.py'),
    edge('pkg/cli.py', 'pkg/report.py', 9), edge('pkg/cli.py', 'pkg/parsers.py', 2),
    edge('pkg/parsers.py', 'pkg/models.py'),
    edge('tests/test_cli.py', 'pkg/cli.py'),
  ];
  assert.deepEqual(readingOrder(paths, edges), ['pkg/__main__.py', 'pkg/cli.py', 'pkg/parsers.py', 'pkg/report.py', 'pkg/models.py']);
});

test('tests are never numbered and a project without an entry file has no reading order', () => {
  assert.deepEqual(readingOrder(['a.py', 'b.py'], [edge('a.py', 'b.py'), edge('b.py', 'a.py')]), []);
  assert.deepEqual(readingOrder(['tests/test_a.py', 'a.py'], [edge('tests/test_a.py', 'a.py')]), []);
  assert.deepEqual(readingOrder(['a.py'], []), []);
});

test('the numbering is limited and cycles do not loop', () => {
  const paths = ['main.py', ...Array.from({ length: 12 }, (_, index) => `m${index}.py`)];
  const edges = paths.slice(1).map((path, index) => edge('main.py', path, index + 1));
  assert.equal(readingOrder(paths, edges).length, 12);
});

test('numbers follow the layers of the picture, top to bottom and left to right', () => {
  const paths = ['pkg/__main__.py', 'pkg/analysis.py', 'pkg/report.py', 'pkg/parsers.py', 'pkg/errors.py'];
  const edges = [
    edge('pkg/__main__.py', 'pkg/report.py', 1), edge('pkg/__main__.py', 'pkg/analysis.py', 2),
    edge('pkg/analysis.py', 'pkg/parsers.py'), edge('pkg/report.py', 'pkg/parsers.py'), edge('pkg/parsers.py', 'pkg/errors.py'),
  ];
  const numbers = layoutNumbers(readingOrder(paths, edges), dependencyLayers(paths, edges));
  const picture = dependencyLayers(paths, edges).flat();
  assert.deepEqual([...numbers.keys()], picture);
  assert.deepEqual([...numbers.values()], [1, 2, 3, 4, 5]);
});

test('impact lists every file that depends on the changed one, directly or not', () => {
  const edges = [edge('a.py', 'b.py'), edge('b.py', 'c.py'), edge('tests/test_c.py', 'c.py'), edge('d.py', 'a.py')];
  assert.deepEqual(impactOf('c.py', edges).sort(), ['a.py', 'b.py', 'd.py', 'tests/test_c.py']);
  assert.deepEqual(impactOf('d.py', edges), []);
});
