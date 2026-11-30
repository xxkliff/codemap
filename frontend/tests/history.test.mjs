import assert from 'node:assert/strict';
import test from 'node:test';

import { clearHistory, forgetRepository, loadHistory, rememberRepository } from '../src/history.js';

const memory = () => {
  const data = new Map();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
};

test('the latest repository goes first and repeats are merged', () => {
  const storage = memory();
  rememberRepository('a/one', 1, storage);
  rememberRepository('b/two', 2, storage);
  rememberRepository('a/one', 3, storage);
  assert.deepEqual(loadHistory(storage), [{ repository: 'a/one', openedAt: 3 }, { repository: 'b/two', openedAt: 2 }]);
});

test('the list is limited and items can be forgotten', () => {
  const storage = memory();
  for (let index = 0; index < 25; index += 1) rememberRepository(`o/r${index}`, index, storage);
  assert.equal(loadHistory(storage).length, 20);
  assert.equal(loadHistory(storage)[0].repository, 'o/r24');
  forgetRepository('o/r24', storage);
  assert.equal(loadHistory(storage)[0].repository, 'o/r23');
  assert.deepEqual(clearHistory(storage), []);
});

test('broken or unavailable storage gives an empty list instead of an error', () => {
  const broken = { getItem: () => '{oops', setItem: () => { throw new Error('full'); } };
  assert.deepEqual(loadHistory(broken), []);
  assert.deepEqual(rememberRepository('a/b', 5, broken), [{ repository: 'a/b', openedAt: 5 }]);
  assert.deepEqual(loadHistory({ getItem: () => JSON.stringify([{ repository: 1 }, { repository: 'x/y', openedAt: 1 }]) }), [{ repository: 'x/y', openedAt: 1 }]);
});
