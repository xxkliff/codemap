import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeRows, fileNames } from '../src/route-rows.js';

test('a short step is shown whole, with the important lines marked', () => {
  const rows = codeRows(5, 10, [[12, 13]]);
  assert.deepEqual(rows.map((row) => row.from), [10, 11, 12, 13, 14]);
  assert.deepEqual(rows.filter((row) => row.hit).map((row) => row.from), [12, 13]);
});

test('a long step keeps its signature and the important lines and folds the rest', () => {
  const rows = codeRows(100, 1, [[50, 52]]);
  assert.deepEqual(rows.filter((row) => row.hidden).map((row) => [row.from, row.hidden]), [[4, 44], [55, 46]]);
  assert.deepEqual(rows.filter((row) => !row.hidden).map((row) => row.from), [1, 2, 3, 48, 49, 50, 51, 52, 53, 54]);
});

test('an opened fold shows its lines, and a fold of two lines is not made', () => {
  assert.equal(codeRows(100, 1, [[50, 52]], new Set([4])).filter((row) => !row.hidden).length, 54);
  assert.equal(codeRows(40, 1, [[8, 40]]).some((row) => row.hidden), false);
});

test('a folder is named only when the file name is not enough', () => {
  const name = fileNames(['pkg/main.py', 'pkg/__init__.py', 'pkg/a/fields.py', 'pkg/b/fields.py', 'pkg/main.py']);
  assert.equal(name('pkg/main.py'), 'main.py');
  assert.equal(name('pkg/__init__.py'), 'pkg/__init__.py');
  assert.equal(name('pkg/a/fields.py'), 'a/fields.py');
});
