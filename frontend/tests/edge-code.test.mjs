import assert from 'node:assert/strict';
import test from 'node:test';
import { highlightPython, mergeRanges, windowAround } from '../../codemap/static/edge-code.mjs';

test('colours keywords, strings, numbers and comments and keeps the text intact', () => {
  const line = 'return read("a b", 3)  # note';
  const parts = highlightPython(line);
  assert.equal(parts.map((part) => part.text).join(''), line);
  assert.deepEqual(parts.filter((part) => part.kind).map((part) => [part.text, part.kind]), [
    ['return', 'keyword'], ['"a b"', 'string'], ['3', 'number'], ['# note', 'comment'],
  ]);
});

test('does not mistake a hash inside a string for a comment', () => {
  const parts = highlightPython('x = "#1"');
  assert.deepEqual(parts.filter((part) => part.kind).map((part) => part.kind), ['string']);
});

test('keeps an unfinished string as a string and an empty line as no parts', () => {
  assert.deepEqual(highlightPython('print("abc').filter((part) => part.kind).map((part) => part.kind), ['string']);
  assert.deepEqual(highlightPython(''), []);
});

test('a window around a line stays inside the file', () => {
  assert.deepEqual(windowAround(10, 5), [4, 6]);
  assert.deepEqual(windowAround(10, 1), [1, 2]);
  assert.deepEqual(windowAround(10, 10), [9, 10]);
  assert.deepEqual(windowAround(3, 2, 5, 5), [1, 3]);
});

test('merges overlapping and neighbouring ranges only', () => {
  assert.deepEqual(mergeRanges([[10, 12], [1, 3], [3, 5], [6, 7], [12, 14]]), [[1, 7], [10, 14]]);
  assert.deepEqual(mergeRanges([]), []);
});
