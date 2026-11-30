// Repositories opened before, kept only in this browser (localStorage).
const KEY = 'codemap.history';
const LIMIT = 20;

export function loadHistory(storage = globalThis.localStorage) {
  try {
    const list = JSON.parse(storage.getItem(KEY) ?? '[]');
    return Array.isArray(list)
      ? list.filter((item) => typeof item?.repository === 'string' && Number.isFinite(item.openedAt)).slice(0, LIMIT)
      : [];
  } catch { return []; }
}

function save(list, storage) {
  try { storage.setItem(KEY, JSON.stringify(list)); } catch { /* private mode or full storage: the list lives until reload */ }
  return list;
}

export function rememberRepository(repository, now = Date.now(), storage = globalThis.localStorage) {
  const rest = loadHistory(storage).filter((item) => item.repository !== repository);
  return save([{ repository, openedAt: now }, ...rest].slice(0, LIMIT), storage);
}

export function forgetRepository(repository, storage = globalThis.localStorage) {
  return save(loadHistory(storage).filter((item) => item.repository !== repository), storage);
}

export function clearHistory(storage = globalThis.localStorage) {
  return save([], storage);
}
