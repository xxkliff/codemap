import assert from 'node:assert/strict';
import test from 'node:test';

import { createPlaceStore } from '../../codemap/static/inspector-place.mjs';

const memory = (initial) => {
  const data = new Map(initial ? [['codemap.inspector-place', initial]] : []);
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
};

test('the inspector starts at the bottom and remembers a change', () => {
  const storage = memory();
  const store = createPlaceStore(storage);
  assert.equal(store.get(), 'bottom');
  store.toggle();
  assert.equal(store.get(), 'right');
  assert.equal(createPlaceStore(storage).get(), 'right');
});

test('listeners hear only real changes and can unsubscribe', () => {
  const store = createPlaceStore(memory());
  const heard = [];
  const stop = store.subscribe((place) => heard.push(place));
  store.set('bottom');
  store.set('right');
  store.set('nonsense');
  stop();
  store.set('bottom');
  assert.deepEqual(heard, ['right']);
});

test('a broken saved value or blocked storage falls back to the bottom', () => {
  assert.equal(createPlaceStore(memory('left')).get(), 'bottom');
  const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  const store = createPlaceStore(blocked);
  store.toggle();
  assert.equal(store.get(), 'right');
});

test('two copies of the module share one store', async () => {
  const first = await import('../../codemap/static/inspector-place.mjs?copy=1');
  const second = await import('../../codemap/static/inspector-place.mjs?copy=2');
  first.setPlace('right');
  assert.equal(second.getPlace(), 'right');
  const heard = [];
  second.subscribePlace((place) => heard.push(place));
  first.setPlace('bottom');
  assert.deepEqual(heard, ['bottom']);
});
