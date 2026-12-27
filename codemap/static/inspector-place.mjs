// Where the inspector (description of the selected file) lives: under the graph or in the right panel.
// The choice is kept in this browser; the graph and the right panel both listen to it.
const KEY = 'codemap.inspector-place';
const PLACES = ['bottom', 'right'];

export function createPlaceStore(storage) {
  const listeners = new Set();
  let place = 'bottom';
  try {
    const saved = storage?.getItem(KEY);
    if (PLACES.includes(saved)) place = saved;
  } catch { /* storage may be blocked: the choice then lives until reload */ }
  return {
    get: () => place,
    set(next) {
      if (!PLACES.includes(next) || next === place) return;
      place = next;
      try { storage?.setItem(KEY, place); } catch { /* ignored, see above */ }
      for (const listener of [...listeners]) listener(place);
    },
    toggle() { this.set(place === 'right' ? 'bottom' : 'right'); },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// The graph is loaded as a separate file while the page bundle carries its own copy of this module:
// one shared object keeps both copies talking to the same store.
const SHARED = Symbol.for('codemap.inspector-place');
const store = (globalThis[SHARED] ??= createPlaceStore(globalThis.localStorage));
export const getPlace = store.get;
export const setPlace = store.set;
export const togglePlace = () => store.toggle();
export const subscribePlace = store.subscribe;

// Asks the right panel to open on its "Инспектор" tab (a file or an arrow was just selected).
export const REVEAL_EVENT = 'codemap:reveal-inspector';
export function revealInspector() {
  globalThis.dispatchEvent?.(new Event(REVEAL_EVENT));
}
