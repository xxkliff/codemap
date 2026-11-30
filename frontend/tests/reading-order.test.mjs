import assert from 'node:assert/strict';
import test from 'node:test';

import { readingOrder } from '../../codemap/static/dependency-layers.mjs';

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
  assert.equal(readingOrder(paths, edges).length, 9);
});
