// «Маршрут»: one scenario of the project, step by step, for a person who sees the code for the first time.
import { useEffect, useRef, useState } from 'react';
import { followLink, requestJson, withQuery } from './api.js';
import { askAssistant } from './ask.js';
import { Tooltip } from './ui.jsx';
import { codeRows, fileNames } from './route-rows.js';
import { highlightPython } from '../../codemap/static/edge-code.mjs';
import { plural } from '../../codemap/static/dependency-layers.mjs';

const count = (value, one, few, many) => `${value} ${plural(value, one, few, many)}`;
const NEIGHBOURS = 4;
const AI_NOTE = 'Сценарий, шаги и объяснения составил ИИ по коду этого снимка. Код и номера строк взяты из проекта как есть. Выводы проверяйте по коду.';

// The model puts names from the code between backticks.
const Prose = ({ text }) => text.split(/`([^`\n]+)`/).map((part, at) => (at % 2 ? <code key={at} className="route-name">{part}</code> : part));

const Code = ({ text }) => <code className="code-text">{highlightPython(text).map((part, at) => (part.kind
  ? <span key={at} className={`syntax-${part.kind}`}>{part.text}</span> : part.text))}{text ? '' : ' '}</code>;

function StepCode({ step, name }) {
  const [opened, setOpened] = useState(() => new Set());
  const rows = codeRows(step.lines.length, step.start, step.highlight, opened);
  return <div className="code-block route-code" role="region" tabIndex={0} aria-label={`Код: ${name}, строки ${step.start}–${step.end}`}>
    {rows.map((row) => (row.hidden
      ? <button key={`gap-${row.from}`} className="route-gap" type="button" onClick={() => setOpened(new Set(opened).add(row.from))}>
        ⋯ показать ещё {count(row.hidden, 'строку', 'строки', 'строк')}</button>
      : <div key={row.from} className={`code-row${row.hit ? ' is-hit' : ''}`}>
        <span className="code-ln">{row.from}</span><Code text={step.lines[row.from - step.start]} />
      </div>))}
  </div>;
}

function Neighbours({ paths, names, empty, href, openFile }) {
  if (!paths.length) return <span>{empty}</span>;
  return <>
    {paths.slice(0, NEIGHBOURS).map((path) => <a key={path} className="route-chip" href={href(path)} title={`Открыть ${path}`}
      onClick={(event) => followLink(event, openFile)}>{names(path)}</a>)}
    {paths.length > NEIGHBOURS && <span title={paths.slice(NEIGHBOURS).join('\n')}>и ещё {paths.length - NEIGHBOURS}</span>}
  </>;
}

function RouteMap({ files, names, step, visited, go, href, openFile }) {
  const chain = useRef(null);
  useEffect(() => {
    const box = chain.current;
    const node = box?.querySelector('.is-current');
    if (node) box.scrollLeft += node.getBoundingClientRect().left - box.getBoundingClientRect().left - (box.clientWidth - node.clientWidth) / 2;
  }, [step?.path]);
  const around = { names, href, openFile };

  return <div className="route-map">
    <p className="route-around">{step
      ? <><span>Этот файл используют:</span><Neighbours paths={step.users} empty="никто из файлов проекта" {...around} /></>
      : <span>Маршрут проходит через {count(files.length, 'файл', 'файла', 'файлов')}</span>}</p>
    <ol className="route-chain" ref={chain} aria-label="Файлы маршрута по порядку">
      {files.map((file) => <li key={file.path}>
        <button type="button" title={`${file.path}: к шагу ${file.first}`} aria-current={step?.path === file.path ? 'true' : undefined}
          className={`route-node${step?.path === file.path ? ' is-current' : visited.has(file.path) ? ' is-visited' : ''}`}
          onClick={() => go(file.first)}>
          <code>{names(file.path)}</code>
          {file.role && <span>{file.role}</span>}
        </button>
      </li>)}
    </ol>
    <p className="route-around">{step
      ? <><span>Сам он берёт код из:</span><Neighbours paths={step.takes} empty="ни из одного файла проекта" {...around} /></>
      : <span>Стрелки показывают порядок, в котором мы в них заходим</span>}</p>
  </div>;
}

function Waiting({ loading, problem, retry, selectCenter }) {
  return <div className="route-wait">
    <div>
      <h2>Маршрут по проекту</h2>
      <p>ИИ выбирает простой пример того, что делает проект, находит нужные функции и по шагам объясняет, что в них происходит.</p>
      {loading && <>
        <div className="route-busy" aria-hidden="true" />
        <p className="route-muted" role="status">Составляем маршрут… Обычно это занимает до минуты. Можно открыть другую вкладку: составление не прервётся.</p>
      </>}
      {!loading && problem && <>
        <p className="error" role="alert">{problem}</p>
        <div className="route-actions">
          <button className="command route-action" type="button" onClick={retry}>Повторить</button>
          <button className="command route-action" type="button" onClick={() => selectCenter('overview')}>Открыть обзор</button>
        </div>
      </>}
    </div>
  </div>;
}

function Start({ route }) {
  return <>
    <p className="route-summary"><Prose text={route.summary} /></p>
    <p className="overview-eyebrow">Разберём на примере</p>
    <h3><Prose text={route.question} /></h3>
    {route.example && <div className="code-block route-code route-example">
      {route.example.split('\n').map((line, index) => <div key={index} className="code-row"><Code text={line} /></div>)}
    </div>}
    <p className="route-text">Пройдём по коду проекта за {count(route.steps.length, 'шаг', 'шага', 'шагов')}. На каждом: настоящий фрагмент
      кода и объяснение простыми словами.</p>
  </>;
}

function Finish({ route, selectCenter }) {
  const [answer, setAnswer] = useState(null);
  const { quiz } = route;
  return <>
    <h3>Что вы теперь знаете</h3>
    <ol className="route-takeaways">{route.takeaways.map((text) => <li key={text}><Prose text={text} /></li>)}</ol>
    <section className="route-quiz" aria-labelledby="route-quiz-question">
      <p className="overview-eyebrow">Проверьте себя</p>
      <p id="route-quiz-question"><strong><Prose text={quiz.question} /></strong></p>
      <div className="route-answers" role="group" aria-labelledby="route-quiz-question">
        {quiz.answers.map((item, index) => <button key={item.text} type="button" aria-pressed={answer === index}
          className={`command route-action${answer === index ? (index === quiz.correct ? ' is-right' : ' is-wrong') : ''}`}
          onClick={() => setAnswer(index)}><Prose text={item.text} /></button>)}
      </div>
      <p className="route-reply" role="status">{answer !== null && <Prose text={quiz.answers[answer].reply} />}</p>
    </section>
    <p className="route-muted">Что дальше:</p>
    <div className="route-actions">
      <button className="command route-action" type="button" onClick={() => askAssistant(`Что ещё важно знать о том, «${route.title.toLowerCase()}»?`)}>Задать свой вопрос</button>
      <button className="command route-action" type="button" onClick={() => selectCenter('graph')}>Посмотреть все файлы на графе</button>
    </div>
  </>;
}

export function ProjectRoute({ active, snapshot, urls, openFile, selectCenter }) {
  const [state, setState] = useState({ route: null, problem: '', loading: true, version: 0 });
  const [at, setAt] = useState(0);
  const request = useRef(null);
  const stage = useRef(null);

  async function load(fresh = false) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState((current) => ({ ...current, problem: '', loading: true }));
    try {
      const { data } = await requestJson(fresh ? urls.route : withQuery(urls.route, snapshot),
        fresh ? { method: 'POST', body: snapshot, signal: controller.signal } : { signal: controller.signal });
      if (data.available) {
        setState((current) => ({ route: data.route, problem: '', loading: false, version: current.version + 1 }));
        setAt(0);
      } else setState((current) => ({ ...current, problem: data.reason, loading: false }));
    } catch (failure) {
      if (!controller.signal.aborted) setState((current) => ({ ...current, problem: failure.message, loading: false }));
    }
  }

  // The route is composed when the tab is first opened and goes on composing if the person looks elsewhere.
  useEffect(() => { if (active && !request.current) load(); }, [active]);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { stage.current?.scrollTo(0, 0); }, [at]);

  const { route, problem, loading } = state;
  const panel = { id: 'route-content', role: 'tabpanel', 'aria-labelledby': 'route-mode-tab', hidden: !active, tabIndex: 0 };
  if (!route) {
    return <section {...panel} className="center-route is-waiting">
      <Waiting loading={loading} problem={problem} retry={() => load()} selectCenter={selectCenter} />
    </section>;
  }

  const total = route.steps.length;
  const end = total + 1; // 0 is the question, end is the summary
  const step = route.steps[at - 1];
  const go = (target) => setAt(Math.min(end, Math.max(0, target)));
  const files = [];
  route.steps.forEach((item, index) => {
    if (!files.some((file) => file.path === item.path)) files.push({ path: item.path, role: item.file_role, first: index + 1 });
  });
  const names = fileNames(route.steps.flatMap((item) => [item.path, ...item.takes, ...item.users]));
  const visited = new Set(route.steps.slice(0, Math.max(0, at - 1)).map((item) => item.path));
  const href = (path) => withQuery(urls.index, { ...snapshot, file: path }).href;
  const nextLabel = at === 0 ? 'Начать →' : at === end ? 'Пройти ещё раз' : at === total ? 'К итогам →'
    : `Дальше: ${step.next || route.steps[at].title} →`;

  function keys(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target.closest('input, textarea, select, .route-code, .route-chain')) return;
    const change = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!change) return;
    event.preventDefault();
    go(at + change);
  }

  const item = (target, mark, label) => <button type="button" className={`route-item${target < at ? ' is-done' : ''}`}
    aria-current={at === target ? 'step' : undefined} onClick={() => go(target)}>
    <span className="route-mark" aria-hidden="true">{mark}</span><span className="route-label">{label}</span>
  </button>;

  return <section {...panel} className="center-route" onKeyDown={keys}>
    <header className="route-head">
      <h2>{route.title}</h2>
      <Tooltip content={AI_NOTE} side="bottom">
        <span className="graph-ai-badge" tabIndex={0} aria-label={AI_NOTE}>составлено ИИ</span>
      </Tooltip>
      {loading && <p className="route-muted" role="status">ИИ составляет новый маршрут…</p>}
      {!loading && problem && <p className="error" role="alert">{problem}</p>}
      <button className="command route-action route-again" type="button" disabled={loading} onClick={() => load(true)}>Составить заново</button>
    </header>

    <RouteMap {...{ files, names, step, visited, go, href, openFile }} />

    <div className="route-body">
      <nav className="route-list" aria-label="Шаги маршрута">
        <div className="route-progress" role="progressbar" aria-label="Пройдено шагов" aria-valuemin={0} aria-valuemax={total}
          aria-valuenow={Math.min(total, at)}><i style={{ inlineSize: `${Math.min(total, at) / total * 100}%` }} /></div>
        <ol>
          <li>{item(0, '?', 'С чего всё начинается')}</li>
          {route.steps.map((entry, index) => <li key={`${entry.path}:${entry.start}`}>
            {entry.phase !== route.steps[index - 1]?.phase && <p className="route-phase">{entry.phase}</p>}
            {item(index + 1, index + 1 < at ? '✓' : index + 1, <Prose text={entry.title} />)}
          </li>)}
          <li className="route-last">{item(end, '!', 'Итоги')}</li>
        </ol>
      </nav>
      <div className="route-stage" ref={stage}>
        <div className="route-page" key={`${state.version}:${at}`}>
          {at === 0 && <Start route={route} />}
          {step && <>
            <p className="route-where">Шаг {at} из {total} · <code>{step.path}</code>{step.symbol && <> · <code>{step.symbol}</code></>}</p>
            <h3><Prose text={step.title} /></h3>
            <p className="route-text"><Prose text={step.text} /></p>
            {step.look && <p className="route-look"><strong>Что посмотреть:</strong> <Prose text={step.look} /></p>}
            <StepCode step={step} name={names(step.path)} />
          </>}
          {at === end && <Finish route={route} selectCenter={selectCenter} />}
        </div>
      </div>
    </div>

    <footer className="route-nav">
      <button className="command route-action" type="button" aria-disabled={at === 0} onClick={() => go(at - 1)}>← Назад</button>
      {step && <button className="command route-action" type="button" onClick={() => openFile(step.url)}>Открыть файл</button>}
      <p className="sr-only" role="status">{step ? `Шаг ${at} из ${total}: ${step.title}` : at === end ? 'Итоги маршрута' : ''}</p>
      <button className="command route-action route-next" type="button" onClick={() => go(at === end ? 0 : at + 1)}>{nextLabel}</button>
    </footer>
  </section>;
}
