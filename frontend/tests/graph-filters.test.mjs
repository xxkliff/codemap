import assert from 'node:assert/strict';
import test from 'node:test';
import { filterGraph } from '../src/graph-filters.js';

const paths = ['main.py', 'test_main.py', 'helper.py', 'unused.py'];
const edges = [{ source: 'test_main.py', target: 'main.py' }, { source: 'main.py', target: 'helper.py' }];
const roles = new Map([['test_main.py', 'test']]);

test('test filtering removes incident edges and keeps a selected test available', () => {
  assert.deepEqual(filterGraph(paths, edges, 'main.py', { showTests: false, showIsolated: true, roles }), {
    paths: ['main.py', 'helper.py', 'unused.py'], edges: [edges[1]],
  });
  assert.deepEqual(filterGraph(paths, edges, 'test_main.py', { showTests: false, showIsolated: true, roles }), { paths, edges });
});

test('isolation is checked after test filtering and retains the selected file', () => {
  const links = [edges[0]];
  assert.deepEqual(filterGraph(paths, links, 'unused.py', { showTests: false, showIsolated: false, roles }), {
    paths: ['unused.py'], edges: [],
  });
  assert.deepEqual(filterGraph(paths, links, '', { showTests: false, showIsolated: false, roles }), { paths: [], edges: [] });
});
