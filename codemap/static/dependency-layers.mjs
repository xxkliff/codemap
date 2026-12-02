export function dependencyLayers(paths, edges) {
  const imports = new Map(paths.map((path) => [path, new Set()]));
  for (const { source, target } of edges) {
    if (imports.has(source) && imports.has(target)) imports.get(source).add(target);
  }

  const index = new Map();
  const lowLink = new Map();
  const stack = [];
  const pending = new Set();
  const components = [];
  const componentOf = new Map();

  function visit(path) {
    const current = index.size;
    index.set(path, current);
    lowLink.set(path, current);
    stack.push(path);
    pending.add(path);

    for (const target of imports.get(path)) {
      if (!index.has(target)) {
        visit(target);
        lowLink.set(path, Math.min(lowLink.get(path), lowLink.get(target)));
      } else if (pending.has(target)) {
        lowLink.set(path, Math.min(lowLink.get(path), index.get(target)));
      }
    }

    if (lowLink.get(path) === current) {
      const component = [];
      let member;
      do {
        member = stack.pop();
        pending.delete(member);
        componentOf.set(member, components.length);
        component.push(member);
      } while (member !== path);
      components.push(component.sort());
    }
  }

  for (const path of imports.keys()) {
    if (!index.has(path)) visit(path);
  }

  // Tarjan finishes each component after its dependencies. In reverse order,
  // every importer can contribute to its dependency's depth before it is visited.
  const depths = components.map(() => 0);
  for (let component = components.length - 1; component >= 0; component -= 1) {
    for (const path of components[component]) {
      for (const target of imports.get(path)) {
        const dependency = componentOf.get(target);
        if (component !== dependency) {
          depths[dependency] = Math.max(depths[dependency], depths[component] + 1);
        }
      }
    }
  }

  const layers = [];
  for (const [componentIndex, component] of components.entries()) {
    const depth = depths[componentIndex];
    layers[depth] ??= [];
    layers[depth].push(component);
  }
  return layers.map((layer) => layer.sort(([a], [b]) => (a < b ? -1 : 1)).flat());
}

// Files in the order Python would need them: every dependency comes before its importer.
// Imports are followed in the order of their first line; cycles are cut where they close.
export function loadOrder(start, edges) {
  const imports = new Map();
  for (const { source, target, lines } of edges) {
    if (!imports.has(source)) imports.set(source, []);
    imports.get(source).push({ target, line: Math.min(...lines) });
  }
  for (const list of imports.values()) list.sort((a, b) => a.line - b.line || (a.target < b.target ? -1 : 1));

  const seen = new Set();
  const order = [];
  function visit(path) {
    if (seen.has(path)) return;
    seen.add(path);
    for (const { target } of imports.get(path) ?? []) visit(target);
    order.push(path);
  }
  visit(start);
  return order;
}

// Where to start reading: the program's entry file first, then the files it imports, in the order
// of the import lines (breadth first). Tests are left out; only files reachable from the start get a number.
export function readingOrder(paths, edges, limit = 12) {
  const isTest = (path) => /(^|\/)tests?\//.test(path) || /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(path);
  const imports = new Map(paths.map((path) => [path, []]));
  const importers = new Map(paths.map((path) => [path, 0]));
  for (const { source, target, lines } of edges) {
    if (!imports.has(source) || !imports.has(target) || isTest(source) || isTest(target)) continue;
    imports.get(source).push({ target, line: Math.min(...lines) });
    importers.set(target, importers.get(target) + 1);
  }
  for (const list of imports.values()) list.sort((a, b) => a.line - b.line || (a.target < b.target ? -1 : 1));

  const reach = (start) => {
    const found = new Set([start]);
    const queue = [start];
    for (const path of queue) {
      for (const { target } of imports.get(path)) if (!found.has(target)) { found.add(target); queue.push(target); }
    }
    return found.size;
  };
  const preferred = /^(__main__|main|cli|app|run|manage|server)\.py$/;
  const candidates = paths.filter((path) => !isTest(path) && imports.get(path).length && !importers.get(path));
  const score = (path) => [reach(path), preferred.test(path.split('/').at(-1)) ? 1 : 0];
  candidates.sort((a, b) => {
    const [reachA, entryA] = score(a);
    const [reachB, entryB] = score(b);
    return entryB - entryA || reachB - reachA || (a < b ? -1 : 1);
  });
  const start = candidates[0];
  if (!start) return [];
  const order = [start];
  const seen = new Set(order);
  for (const path of order) {
    for (const { target } of imports.get(path)) {
      if (!seen.has(target)) { seen.add(target); order.push(target); }
    }
  }
  return order.slice(0, limit);
}

// The numbers follow the picture: top to bottom, left to right, so they never jump around the screen.
export function layoutNumbers(order, layers) {
  const wanted = new Set(order);
  return new Map(layers.flat().filter((path) => wanted.has(path)).map((path, index) => [path, index + 1]));
}

// Every file that imports `path`, directly or through other files: what a change in it can reach.
export function impactOf(path, edges) {
  const importers = new Map();
  for (const { source, target } of edges) importers.set(target, [...(importers.get(target) ?? []), source]);
  const seen = new Set([path]);
  const queue = [path];
  for (const current of queue) {
    for (const source of importers.get(current) ?? []) if (!seen.has(source)) { seen.add(source); queue.push(source); }
  }
  return queue.slice(1);
}

export const ROLES = {
  entry: { title: 'Точка входа', hint: 'С него начинается работа: его никто не импортирует, а он использует другие файлы.' },
  base: { title: 'Основа', hint: 'Не зависит от других файлов проекта, зато на нём держатся другие.' },
  middle: { title: 'Рабочий модуль', hint: 'Использует другие файлы и сам нужен другим.' },
  test: { title: 'Тесты', hint: 'Проверяют работу других файлов, в самой программе не участвуют.' },
  alone: { title: 'Сам по себе', hint: 'Не связан с другими Python-файлами проекта.' },
};

export function fileRole(path, importers, imports) {
  const name = path.split('/').at(-1);
  if (/(^|\/)tests?\//.test(path) || /^test_.*\.py$|_test\.py$/.test(name) || name === 'conftest.py') return 'test';
  if (!importers && !imports) return 'alone';
  if (!importers) return 'entry';
  if (!imports) return 'base';
  return 'middle';
}

export function plural(count, one, few, many) {
  const tail = count % 100;
  const last = count % 10;
  if (tail > 10 && tail < 20) return many;
  if (last === 1) return one;
  return last >= 2 && last <= 4 ? few : many;
}
