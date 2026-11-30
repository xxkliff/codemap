import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fileRole, loadOrder, plural, ROLES } from '../../codemap/static/dependency-layers.mjs';
import { createEdgeView } from '../../codemap/static/edge-code.mjs';
import { followLink, requestJson, withQuery } from './api.js';
import { Icon } from './icons.jsx';

const basename = (path) => path.split('/').at(-1);
const firstImport = (edge) => Math.min(...edge.lines);
const files = (count) => `${count} ${plural(count, 'файл', 'файла', 'файлов')}`;

function useFileInsight(url, path, active) {
  const [saved, setSaved] = useState(() => new Map());
  const [failure, setFailure] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const key = url && path ? `${url}\n${path}` : '';
  const result = saved.get(key);
  const error = failure?.key === key && failure.attempt === attempt ? failure.error : '';

  useEffect(() => {
    if (!active || !key || result || error) return;
    const controller = new AbortController();
    requestJson(withQuery(url, { path }), { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setSaved((previous) => new Map(previous).set(key, data));
      })
      .catch((error) => {
        if (!controller.signal.aborted) setFailure({ key, attempt, error: error.message });
      });
    return () => controller.abort();
  }, [active, attempt, error, key, path, result, url]);

  return { result, error, pending: Boolean(key && !result && !error), retry: () => setAttempt(attempt + 1) };
}

function FileInsight({ description }) {
  const { result, error, pending, retry } = description;
  if (pending) return <p className="loading" role="status">ИИ читает файл и готовит описание…</p>;
  if (error) return <><p className="error" role="alert">Описание от ИИ не получено. {error}</p>
    <button className="command" type="button" onClick={retry}>Повторить</button></>;
  if (!result?.available) return result?.reason ? <p className="graph-lead">{result.reason}</p> : null;
  const { insight } = result;
  const descriptionHint = 'ИИ читал только код этого файла и его связи, поэтому возможны неточности.';
  return <section className="graph-card graph-insight">
    <h3>Что это за файл <span className="graph-ai-badge" title={descriptionHint} tabIndex={0}
      aria-label={`Описание от ИИ. ${descriptionHint}`}>описание от ИИ</span></h3>
    <p className="graph-ai-name"><strong>{insight.title}</strong><span className="graph-ai-kind">{insight.kind}</span></p>
    <p>{insight.purpose}</p>
    {insight.flow && <p className="graph-lead">{insight.flow}</p>}
  </section>;
}

function readSections(key) {
  try { return JSON.parse(localStorage.getItem(key)) ?? {}; }
  catch { return {}; }
}

function DetailSection({ title, count, lead, children, open, onOpenChange }) {
  return <details className="graph-card inspector-section" open={open} onToggle={(event) => {
    const expanded = event.currentTarget.open;
    if (expanded !== open) onOpenChange(expanded);
  }}>
    <summary><Icon name="chevron" className="inspector-chevron" /><span>{title}</span>
      {count !== undefined && <span className="graph-count">{count}</span>}</summary>
    {lead && <p className="graph-lead">{lead}</p>}
    {children}
  </details>;
}

function FileLink({ path, href, current, selectFile }) {
  if (current) return <span className="graph-link is-current" aria-current="page" title={path}>{basename(path)}</span>;
  return <a className="graph-link inspector-file-link" href={href} title={path} aria-label={`Выбрать файл ${path}`}
    onClick={(event) => followLink(event, (_, trigger) => selectFile(path, trigger))}>{basename(path)}</a>;
}

function LineButton({ path, line, openFile }) {
  return <button className="graph-link" type="button" title={`${path} · стр. ${line}`}
    onClick={(event) => openFile(path, { startLine: line, endLine: line, trigger: event.currentTarget })}>стр. {line}</button>;
}

function SymbolList({ path, symbols, insight, openFile }) {
  const summaries = new Map(insight?.parts.map(({ name, summary }) => [name, summary]));
  return <ul className="graph-symbols" role="list">
    {symbols.map(({ name, line, kind, doc }) => <li key={`${name}:${line}`}>
      <span className={`graph-kind kind-${kind}`}>{kind === 'class' ? 'класс' : 'функция'}</span>
      <code className="graph-what">{kind === 'class' ? name : `${name}()`}</code>
      <LineButton {...{ path, line, openFile }} />
      {doc && <span className="graph-doc">{doc}</span>}
      {summaries.has(name) && <span className="graph-ai-summary">{summaries.get(name)}</span>}
    </li>)}
  </ul>;
}

function Dependency({ edge, outgoing, fileUrls, openFile, selectFile, showEdge }) {
  const other = outgoing ? edge.target : edge.source;
  return <div className="graph-edge">
    <p className="graph-edge-title">
      <FileLink path={other} href={fileUrls.get(other)} selectFile={selectFile} />
      {edge.names.length > 0 && <>{outgoing ? ' ' : ' импортирует '}<span className="graph-chips">
        {edge.names.map((name) => <code className="graph-chip" key={name}>{name}</code>)}
      </span></>}
      <span className="graph-line"> · </span>
      <button className="graph-link inspector-edge-action" type="button"
        aria-label={`Код связи ${edge.source} → ${edge.target}, стр. ${edge.lines.join(', ')}`}
        onClick={(event) => showEdge(edge, event.currentTarget)}>Код связи · стр. {edge.lines.join(', ')}</button>
    </p>
    {edge.uses.length > 0 && <ul className="graph-uses" role="list">
      {edge.uses.map(({ owner, name, line }, index) => <li key={`${owner}:${name}:${line}:${index}`}>
        {owner === '<модуль>' ? <span className="graph-who">сам модуль</span> : <code className="graph-who">{owner}()</code>}
        <span className="graph-verb"> использует </span><code className="graph-what">{name}</code>
        <span className="graph-line"> · </span><LineButton path={edge.source} {...{ line, openFile }} />
      </li>)}
    </ul>}
  </div>;
}

function SelectedFile({ path, node, graph, heading, description, openFile, selectFile, showEdge, snapshotKey }) {
  const storageKey = `codemap.inspector-sections:${snapshotKey}:${path}`;
  const [sections, setSections] = useState(() => readSections(storageKey));
  const insight = description.result?.insight;
  const symbols = node?.symbols ?? [];
  const edges = graph.data?.edges ?? [];
  const fileUrls = new Map(graph.data?.nodes.map(({ path, file_url }) => [path, file_url]));
  const outgoing = node ? edges.filter((edge) => edge.source === path).sort((a, b) => firstImport(a) - firstImport(b)) : [];
  const incoming = node ? edges.filter((edge) => edge.target === path).sort((a, b) => firstImport(a) - firstImport(b)) : [];
  const order = node ? loadOrder(path, edges) : [];
  const role = node ? fileRole(path, incoming.length, outgoing.length) : null;
  const isPython = path.toLowerCase().endsWith('.py');

  function sectionState(name, defaultOpen) {
    return {
      open: typeof sections[name] === 'boolean' ? sections[name] : defaultOpen,
      onOpenChange: (open) => {
        const next = { ...sections, [name]: open };
        setSections(next);
        try { localStorage.setItem(storageKey, JSON.stringify(next)); }
        catch { /* The current file keeps its state when browser storage is unavailable. */ }
      },
    };
  }

  return <>
    <header className="graph-details-head">
      <div className="graph-details-title">
        <h2 ref={heading} tabIndex={-1}>{basename(path)}
          {role && <span className={`graph-role role-${role}`}>{ROLES[role].title}</span>}</h2>
        <p className="graph-path">{path}</p>
      </div>
    </header>
    <div className="graph-details-actions"><button className="command" type="button"
      onClick={(event) => openFile(path, { trigger: event.currentTarget })}>Открыть код</button></div>
    {isPython && !graph.data && (graph.error
      ? <><p className="error" role="alert">{graph.error}</p>
        <button className="command" type="button" onClick={graph.retry}>Повторить</button></>
      : graph.loading && <p className="loading" role="status">Загружаем сведения о файле…</p>)}
    {node && <>
      <FileInsight description={description} />
      <p className="graph-summary">{ROLES[role].hint}{' '}
        {symbols.length ? `Определяет ${symbols.length} ${plural(symbols.length, 'функцию или класс', 'функции или класса', 'функций и классов')}`
          : 'Своих функций и классов не определяет'}.
        {' '}{outgoing.length ? `Использует ${files(outgoing.length)}` : 'Не использует другие файлы проекта'}.
        {' '}{incoming.length ? `Его импортируют ${files(incoming.length)}` : 'Другие файлы его не импортируют'}.</p>
      <DetailSection title="Функции и классы" count={symbols.length}
        {...sectionState('symbols', Boolean(symbols.length && !incoming.length && !outgoing.length))}
        lead={symbols.length ? '' : 'В файле только код верхнего уровня.'}>
        <SymbolList {...{ path, symbols, insight, openFile }} />
      </DetailSection>
      <DetailSection title="Исходящие зависимости" count={outgoing.length}
        {...sectionState('outgoing', outgoing.length > 0)}
        lead={outgoing.length ? 'Файлы, к которым обращается этот файл, в порядке импортов.' : 'Файл не импортирует другие файлы проекта.'}>
        {outgoing.map((edge) => <Dependency key={edge.target} outgoing {...{ edge, fileUrls, openFile, selectFile, showEdge }} />)}
      </DetailSection>
      <DetailSection title="Входящие зависимости" count={incoming.length}
        {...sectionState('incoming', incoming.length > 0)}
        lead={incoming.length ? 'Файлы, которые импортируют выбранный файл.' : 'Другие файлы проекта не импортируют этот файл.'}>
        {incoming.map((edge) => <Dependency key={edge.source} {...{ edge, fileUrls, openFile, selectFile, showEdge }} />)}
      </DetailSection>
      <DetailSection title="Порядок загрузки" {...sectionState('order', false)} lead={order.length > 1
        ? 'Python подключает файлы по порядку, начиная с зависимостей.' : 'Файл загружается сам по себе.'}>
        {order.length > 1 && <ol className="graph-chain" role="list">
          {order.map((item) => <li key={item}><FileLink path={item} href={fileUrls.get(item)} current={item === path} selectFile={selectFile} /></li>)}
        </ol>}
      </DetailSection>
    </>}
  </>;
}

function EdgeDetail({ edge, edgeCodeUrl, active, openFile, selectFile, close }) {
  const mount = useRef(null);
  const dialog = useRef(null);
  const actions = useRef(null);
  actions.current = { openFile, selectFile, close };

  useLayoutEffect(() => {
    const inline = mount.current;
    const comparison = dialog.current;
    const { element, destroy } = createEdgeView(edge, {
      edgeCodeUrl,
      onSelect: (path) => actions.current.selectFile(path),
      onClose: () => actions.current.close(),
      openPath: (path) => {
        if (comparison.open) comparison.querySelector('.edge-expand')?.click();
        actions.current.openFile(path);
      },
      setExpanded: (expanded) => {
        if (expanded) {
          comparison.append(element);
          comparison.showModal();
        } else if (comparison.open) {
          inline.append(element);
          comparison.close();
        }
      },
    });
    inline.append(element);
    return () => { destroy(); element.remove(); };
  }, [edge, edgeCodeUrl]);

  useLayoutEffect(() => {
    if (!active && dialog.current.open) dialog.current.querySelector('.edge-expand')?.click();
  }, [active]);

  return <><div ref={mount} />
    <dialog ref={dialog} className="inspector-comparison" aria-label="Код связанных файлов" onCancel={(event) => {
      event.preventDefault();
      event.currentTarget.querySelector('.edge-expand')?.click();
    }} /></>;
}

export function Inspector({ selected, graph, openFile, selectFile, active, selectedEdge, selectEdge, clearEdge, snapshotKey }) {
  const fileBody = useRef(null);
  const edgeBody = useRef(null);
  const heading = useRef(null);
  const edgeTrigger = useRef(null);
  const focusFile = useRef(null);
  const node = graph.data?.nodes.find(({ path }) => path === selected);
  const description = useFileInsight(graph.data?.insight_url, node?.path, active && !selectedEdge);

  useLayoutEffect(() => {
    fileBody.current.scrollTop = 0;
    if (active && focusFile.current === selected && document.activeElement === document.body) {
      heading.current?.focus({ preventScroll: true });
    }
    focusFile.current = null;
  }, [selected]);
  useLayoutEffect(() => {
    if (edgeTrigger.current?.edge !== selectedEdge) edgeTrigger.current = null;
    if (!selectedEdge) return;
    edgeBody.current.scrollTop = 0;
    if (edgeTrigger.current) edgeBody.current.focus({ preventScroll: true });
  }, [selectedEdge]);

  function showEdge(edge, trigger) {
    edgeTrigger.current = { edge, trigger };
    selectEdge(edge);
  }

  function followFile(path, trigger) {
    focusFile.current = document.activeElement === trigger ? path : null;
    selectFile(path);
  }

  function dismissEdge() {
    clearEdge();
    const trigger = edgeTrigger.current?.trigger;
    edgeTrigger.current = null;
    requestAnimationFrame(() => {
      const target = trigger?.getClientRects().length ? trigger : heading.current;
      target?.focus({ preventScroll: true });
    });
  }

  return <div id="inspector-content" className="question-tab-panel inspector-tab-panel" role="tabpanel"
    aria-labelledby="inspector-tab" hidden={!active}>
    <div ref={fileBody} className="question-body inspector-body" role="region" aria-label="Выбранный файл"
      tabIndex={0} hidden={Boolean(selectedEdge)}>
      {selected ? <SelectedFile key={selected} path={selected} selectFile={followFile}
        {...{ node, graph, heading, description, openFile, showEdge, snapshotKey }} />
        : <p className="graph-lead">Выберите файл в дереве или на графе.</p>}
    </div>
    {selectedEdge && <div ref={edgeBody} className="question-body inspector-edge-detail" role="region" aria-label="Связь файлов" tabIndex={0}>
      <EdgeDetail edge={selectedEdge} edgeCodeUrl={graph.data?.edge_code_url} close={dismissEdge}
        {...{ active, openFile, selectFile }} />
    </div>}
  </div>;
}
