export function filterGraph(paths, edges, selected, { showTests, showIsolated, roles }) {
  if (showTests && showIsolated) return { paths, edges };
  const visible = new Set(paths.filter((path) => showTests || path === selected || roles.get(path) !== 'test'));
  const visibleEdges = edges.filter(({ source, target }) => visible.has(source) && visible.has(target));
  if (!showIsolated) {
    const linked = new Set(visibleEdges.flatMap(({ source, target }) => [source, target]));
    for (const path of visible) if (path !== selected && !linked.has(path)) visible.delete(path);
  }
  return { paths: [...visible], edges: visibleEdges };
}
