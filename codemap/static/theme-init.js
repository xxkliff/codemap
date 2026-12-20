(() => {
  // The cookie is read first: it is the same on every port, the storage is not.
  let saved = document.cookie.match(/(?:^|; )codemap-theme=(light|dark|graphite)/)?.[1] ?? null;
  let savedGraph = document.cookie.match(/(?:^|; )codemap-graph-theme=(zed|70d3ef8)/)?.[1] ?? null;
  try {
    saved ??= localStorage.getItem('codemap-theme');
    savedGraph ??= localStorage.getItem('codemap-graph-theme');
  } catch {
    // Keep the default when storage is unavailable.
  }
  // Графит/Серый — тема по умолчанию: пока человек сам не выбрал светлую или тёмную.
  const chosen = saved === 'light' || saved === 'dark' ? saved : 'graphite';
  const graphTheme = savedGraph === '70d3ef8' ? '70d3ef8' : 'zed';
  const theme = chosen === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.graphTheme = graphTheme;
  if (chosen === 'graphite') document.documentElement.dataset.palette = chosen;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme);
})();
