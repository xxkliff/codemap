import { fileRole } from '../../codemap/static/dependency-layers.mjs';

// Role of every Python file (entry, base, middle, test, alone), computed from the import graph.
export function roleMap(graph) {
  const roles = new Map();
  if (!graph) return roles;
  const importers = new Map(graph.nodes.map(({ path }) => [path, new Set()]));
  const imports = new Map(graph.nodes.map(({ path }) => [path, new Set()]));
  for (const { source, target } of graph.edges) {
    importers.get(target)?.add(source);
    imports.get(source)?.add(target);
  }
  for (const { path } of graph.nodes) roles.set(path, fileRole(path, importers.get(path).size, imports.get(path).size));
  return roles;
}

// How many different files import each file.
export function importerCounts(graph) {
  const counts = new Map();
  for (const { source, target } of graph?.edges ?? []) {
    counts.set(target, new Set([...(counts.get(target) ?? []), source]));
  }
  return new Map([...counts].map(([path, set]) => [path, set.size]));
}

export function repoStats(paths, roles) {
  const tests = [...roles.values()].filter((role) => role === 'test').length;
  return { files: paths.length, modules: roles.size - tests, tests };
}
