import { plural } from '../../codemap/static/dependency-layers.mjs';

export function AppShell({ snapshot, mobileView, center, graphTheme, treeOpen, header, statusbar, children }) {
  return (
    <main
      className={`workspace${snapshot ? '' : ' workspace-empty'}`}
      data-mobile-view={mobileView}
      data-center-view={center}
      data-graph-theme={graphTheme}
      data-tree-collapsed={Boolean(snapshot) && !treeOpen ? 'true' : undefined}
    >
      {header}
      {children}
      {statusbar}
    </main>
  );
}

export function StatusBar({ graphStats, totalFiles, activePath, llmUrl, activeProvider, connText }) {
  return (
    <footer className="workspace-statusbar" aria-label="Строка состояния">
      <div className="statusbar-left">
        <span className="statusbar-item">
          {graphStats
            ? `${graphStats.nodes} ${plural(graphStats.nodes, 'модуль', 'модуля', 'модулей')} · ${graphStats.edges} ${plural(graphStats.edges, 'связь', 'связи', 'связей')}`
            : `${totalFiles} ${plural(totalFiles, 'файл', 'файла', 'файлов')}`}
        </span>
        {graphStats && (
          <>
            <span className="statusbar-sep" aria-hidden="true">·</span>
            <span className="statusbar-item statusbar-files">
              {`${totalFiles} ${plural(totalFiles, 'файл', 'файла', 'файлов')} всего`}
            </span>
          </>
        )}
        {activePath && (
          <>
            <span className="statusbar-sep statusbar-file-sep" aria-hidden="true">·</span>
            <code className="statusbar-file" title={activePath}>{activePath}</code>
          </>
        )}
      </div>
      <div className="statusbar-right">
        {llmUrl && (
          <span
            className="statusbar-conn"
            data-ready={activeProvider ? String(activeProvider.ready) : undefined}
            title={activeProvider ? `${activeProvider.title}: ${activeProvider.detail}` : 'Проверяем доступность модели'}
          >
            <i className="model-dot" data-ready={activeProvider ? String(activeProvider.ready) : undefined} aria-hidden="true" />
            <span>{connText}</span>
          </span>
        )}
      </div>
    </footer>
  );
}
