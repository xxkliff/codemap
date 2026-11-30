import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.jsx';

export function ImportGraph({ active, resource, moduleUrl, selectedPath, selectedEdge, selectFile, inspectEdge, openFile }) {
  const { data, loading, error, retry } = resource;
  const [renderer, setRenderer] = useState(null);
  const [moduleError, setModuleError] = useState('');
  const [moduleAttempt, setModuleAttempt] = useState(0);
  const graph = useRef(null);
  const controller = useRef(null);
  const controls = useRef(null);
  const selection = useRef(null);
  selection.current = { selectedPath, selectedEdge, selectFile, inspectEdge, openFile };
  const hasNodes = Boolean(data?.nodes.length);

  useEffect(() => {
    if (!active || !hasNodes || renderer || moduleError) return;
    let canceled = false;
    const url = new URL(moduleUrl, location.href);
    if (moduleAttempt) url.searchParams.set('retry', moduleAttempt);
    import(url.href)
      .then(({ renderImportGraph }) => { if (!canceled) setRenderer(() => renderImportGraph); })
      .catch(() => { if (!canceled) setModuleError('Не удалось загрузить граф.'); });
    return () => { canceled = true; };
  }, [active, hasNodes, moduleUrl, renderer, moduleError, moduleAttempt]);

  useEffect(() => {
    if (!active) return;
    const menus = Array.from(controls.current.querySelectorAll('details'));
    const outside = (event) => {
      for (const menu of menus) if (menu.open && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      for (const menu of menus) menu.open = false;
    };
  }, [active]);

  useEffect(() => {
    if (!renderer || !data?.nodes.length) return;
    const instance = renderer(graph.current, data, {
      selectedPath: selection.current.selectedPath,
      onSelect: (path) => selection.current.selectFile(path),
      onEdgeSelect: (edge) => selection.current.inspectEdge(edge),
      openFile: (url) => selection.current.openFile(url),
    });
    controller.current = instance;
    if (selection.current.selectedEdge) instance.setEdge(selection.current.selectedEdge);
    return () => { instance.destroy(); controller.current = null; };
  }, [data, renderer]);

  useEffect(() => { controller.current?.setSelected(selectedPath); }, [selectedPath]);
  useEffect(() => { controller.current?.setEdge(selectedEdge); }, [selectedEdge]);
  useEffect(() => { if (active) controller.current?.resize(); }, [active]);

  const pending = loading || (hasNodes && !renderer && !moduleError);
  const failure = error || moduleError;
  const ready = hasNodes && Boolean(renderer);
  function retryGraph() {
    if (error) retry();
    else {
      setModuleError('');
      setModuleAttempt((attempt) => attempt + 1);
    }
  }

  return <div ref={graph} id="graph-content" className="graph-view center-graph" role="tabpanel"
    aria-labelledby="graph-mode-tab" hidden={!active} tabIndex={0}>
    <form ref={controls} className="graph-controls" hidden={!ready} onKeyDown={(event) => {
      const menu = event.target.closest('details[open]');
      if (event.key !== 'Escape' || event.defaultPrevented || !menu) return;
      event.preventDefault();
      menu.open = false;
      menu.querySelector('summary').focus();
    }}>
      <label className="sr-only" htmlFor="graph-depth">Глубина связей</label>
      <select id="graph-depth" name="depth" defaultValue="1">
        <option value="1">Связи · 1 уровень</option>
        <option value="2">Связи · 2 уровня</option>
        <option value="3">Связи · 3 уровня</option>
        <option value="all">Полный граф</option>
      </select>
      <details className="graph-menu" name="graph-controls-menu">
        <summary className="command">Отображение <Icon name="chevron" /></summary>
        <div className="graph-menu-panel">
          <label htmlFor="graph-layout">Раскладка</label>
          <select id="graph-layout" name="layout" defaultValue="layers">
            <option value="layers">По слоям</option><option value="cose">Свободная (полный граф)</option>
          </select>
          <label htmlFor="graph-direction">Направление слоёв</label>
          <select id="graph-direction" name="direction" defaultValue="vertical">
            <option value="vertical">Сверху вниз</option><option value="horizontal">Слева направо</option>
          </select>
          <div className="graph-options">
            <label><input name="tests" type="checkbox" defaultChecked /> Показывать тесты</label>
            <label><input name="isolated" type="checkbox" defaultChecked /> Показывать изолированные файлы</label>
            <label><input name="directories" type="checkbox" /> Группировать по директориям</label>
            <label className="graph-order"><input name="readingOrder" type="checkbox" defaultChecked /> Нумерация порядка чтения</label>
          </div>
          <p className="hint">Размер узла отражает его связанность. Нажмите на стрелку, чтобы открыть импорт в инспекторе.</p>
        </div>
      </details>
      <details className="graph-menu" name="graph-controls-menu">
        <summary className="command">Выбрать узел <Icon name="chevron" /></summary>
        <div className="graph-menu-panel">
          <label className="sr-only" htmlFor="graph-query">Найти Python-модуль</label>
          <input id="graph-query" name="graph-query" type="search" placeholder="Найти модуль…" autoComplete="off" />
          <label htmlFor="graph-file">Модуль</label><select id="graph-file" name="file" />
          <button className="command" type="submit">Открыть код</button>
        </div>
      </details>
    </form>
    <div className="graph-feedback">
      <p className="loading graph-status" role="status">{pending ? 'Загружаем граф…' : data && !hasNodes ? 'В снимке нет Python-файлов.' : ''}</p>
      {failure && <><p className="error graph-error" role="alert">{failure}</p>
        <button className="command graph-retry" type="button" onClick={retryGraph}>Повторить</button></>}
      <div className="graph-meta" hidden={!ready}>
        <p className="graph-scope-summary" role="status" />
        <div className="graph-key-slot" />
      </div>
      <p className="sr-only graph-selection-status" role="status" />
    </div>
    <div className="graph-frame">
      <div className="graph-canvas" aria-hidden="true" />
      <div className="graph-zoom" role="group" aria-label="Масштаб графа" hidden={!ready}>
        <button className="command graph-zoom-out" type="button" aria-label="Уменьшить"><Icon name="minus" /></button>
        <span className="graph-zoom-level" aria-label="Текущий масштаб">100%</span>
        <button className="command graph-zoom-in" type="button" aria-label="Увеличить"><Icon name="plus" /></button>
        <button className="command graph-fit" type="button">Уместить</button>
      </div>
    </div>
  </div>;
}
