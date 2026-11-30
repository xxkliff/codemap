import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { followLink, withQuery } from './api.js';
import { Icon } from './icons.jsx';

function matchingEntries(paths, term) {
  const files = new Set();
  const folders = new Set();
  for (const path of paths) {
    if (!path.toLowerCase().includes(term)) continue;
    files.add(path);
    for (let slash = path.indexOf('/'); slash !== -1; slash = path.indexOf('/', slash + 1)) {
      folders.add(path.slice(0, slash + 1));
    }
  }
  return { term, files, folders };
}

function Folder({ name, selectedPath, expanded, searchMatch, children }) {
  const details = useRef(null);
  const initiallyOpen = useRef(expanded || Boolean(selectedPath));
  const beforeSearch = useRef(null);

  useLayoutEffect(() => {
    const folder = details.current;
    if (searchMatch) {
      beforeSearch.current ??= folder.open;
      folder.open = true;
    } else if (beforeSearch.current !== null) {
      folder.open = beforeSearch.current;
      beforeSearch.current = null;
    }
  }, [searchMatch]);

  useLayoutEffect(() => {
    if (!selectedPath) return;
    if (beforeSearch.current !== null) beforeSearch.current = true;
    details.current.open = true;
  }, [selectedPath]);

  return <details ref={details} open={initiallyOpen.current || undefined}>
    <summary className="tree-row">
      <Icon name="chevron" className="tree-chevron" /><Icon name="folder" className="entry-icon" />
      <span className="row-name" title={name}>{name}</span>
    </summary>
    {children}
  </details>;
}

function FileTree({ directory, snapshot, index, selectedPath, selectFile, filter, depth = 0, prefix = '' }) {
  return <ul className="tree" style={{ '--depth': depth }} role="list">
    {Object.entries(directory.folders).map(([name, child]) => {
      const branch = `${prefix}${name}/`;
      const hidden = Boolean(filter && !filter.folders.has(branch));
      return <li key={branch} hidden={hidden}>
        <Folder name={name} selectedPath={selectedPath?.startsWith(branch) ? selectedPath : null}
          expanded={depth === 0 && name === 'src'} searchMatch={!hidden && filter?.term}>
          <FileTree directory={child} {...{ snapshot, index, selectedPath, selectFile, filter }} depth={depth + 1} prefix={branch} />
        </Folder>
      </li>;
    })}
    {directory.files.map(([name, path]) => <li key={path} hidden={Boolean(filter && !filter.files.has(path))}>
      <a className="tree-row tree-link" href={withQuery(index, { ...snapshot, file: path }).href} title={path}
        aria-current={selectedPath === path ? 'page' : undefined} onClick={(event) => followLink(event, () => selectFile(path, true))}>
        <Icon name="file" className="entry-icon" /><span className="row-name">{name}</span>
      </a>
    </li>)}
  </ul>;
}

export function FileTreePane({ view, snapshot, selectedPath, selectFile, closeTree, leftResize, leftOpen, center, mobileView }) {
  const [query, setQuery] = useState('');
  const tree = useRef(null);
  const search = useRef(null);
  const paths = view.snapshot.paths;
  const term = query.trim().toLowerCase();
  const filter = useMemo(() => term ? matchingEntries(paths, term) : null, [paths, term]);

  useLayoutEffect(() => {
    const selected = tree.current?.querySelector('.tree-link[aria-current="page"]');
    if (selected?.getClientRects().length) selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selectedPath, center, leftOpen, mobileView, term]);

  function clearSearch() {
    setQuery('');
    search.current.focus();
  }

  function followFirstMatch(event) {
    event.preventDefault();
    if (!filter?.files.size) return;
    const first = [...tree.current.querySelectorAll('.tree-link')].find((link) => link.getClientRects().length);
    first?.click();
  }

  return <nav ref={tree} id="file-browser" className="file-browser" aria-labelledby="files-title">
    <div ref={leftResize} className="tree-resize" />
    <div className="pane-heading tree-heading">
      <h2 id="files-title">Файлы</h2>
      <span className="file-count" title={filter ? 'Найдено файлов' : 'Всего файлов'} role="status">
        <span className="sr-only">{filter ? 'Найдено файлов:' : 'Всего файлов:'} </span>
        {filter ? `${filter.files.size} / ${paths.length}` : paths.length}
      </span>
      <button className="command tree-close" type="button" onClick={closeTree} aria-controls="file-browser"
        aria-label="Скрыть дерево файлов" title="Скрыть дерево файлов"><Icon name="chevron" className="back-chevron" /></button>
    </div>
    <form className="tree-search" role="search" aria-label="Поиск по дереву файлов" onSubmit={followFirstMatch}>
      <label className="sr-only" htmlFor="tree-search">Найти файл по имени или пути</label>
      <input ref={search} id="tree-search" type="search" autoComplete="off" placeholder="Найти файл…"
        aria-controls="tree-results" value={query} onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !query || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          clearSearch();
        }} />
      <button className="command tree-search-clear" type="button" hidden={!query} onClick={clearSearch}
        aria-label="Очистить поиск файлов" title="Очистить поиск файлов">×</button>
    </form>
    <div className="tree-scroll" id="tree-results">
      {filter?.files.size === 0 && <p className="tree-empty">Файлы не найдены.</p>}
      <FileTree directory={view.tree} index={view.urls.index} {...{ snapshot, selectedPath, selectFile, filter }} />
    </div>
  </nav>;
}
