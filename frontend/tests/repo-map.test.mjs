import assert from 'node:assert/strict';
import test from 'node:test';

import { importerCounts, repoStats, roleMap } from '../src/repo-map.js';

const graph = {
  nodes: ['pkg/__main__.py', 'pkg/parsers.py', 'pkg/errors.py', 'pkg/lonely.py', 'tests/test_parsers.py'].map((path) => ({ path })),
  edges: [
    { source: 'pkg/__main__.py', target: 'pkg/parsers.py' }, { source: 'pkg/parsers.py', target: 'pkg/errors.py' },
    { source: 'tests/test_parsers.py', target: 'pkg/parsers.py' }, { source: 'pkg/__main__.py', target: 'pkg/errors.py' },
  ],
};

test('roles follow the imports of each file', () => {
  const roles = roleMap(graph);
  assert.equal(roles.get('pkg/__main__.py'), 'entry');
  assert.equal(roles.get('pkg/parsers.py'), 'middle');
  // errors.py is imported by everybody, but it only reports failures: it is not the foundation of the project
  assert.equal(roles.get('pkg/errors.py'), 'errors');
  assert.equal(roles.get('pkg/lonely.py'), 'alone');
  assert.equal(roles.get('tests/test_parsers.py'), 'test');
  assert.equal(roleMap(null).size, 0);
});

test('importers are counted once per file and the stats separate code from tests', () => {
  const counts = importerCounts(graph);
  assert.equal(counts.get('pkg/parsers.py'), 2);
  assert.equal(counts.get('pkg/errors.py'), 2);
  assert.equal(counts.get('pkg/__main__.py'), undefined);
  assert.deepEqual(repoStats(['README.md', ...graph.nodes.map(({ path }) => path)], roleMap(graph)), { files: 6, modules: 4, tests: 1 });
});
