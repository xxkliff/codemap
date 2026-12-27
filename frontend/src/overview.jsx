import { useEffect, useMemo, useState } from 'react';
import { followLink, requestJson, withQuery } from './api.js';
import { askAssistant } from './ask.js';
import { importerCounts, repoStats } from './repo-map.js';
import { plural, ROLES } from '../../codemap/static/dependency-layers.mjs';

const baseName = (path) => path.split('/').at(-1);
const count = (value, one, few, many) => `${value} ${plural(value, one, few, many)}`;
const QUESTIONS = ['С чего начать читать этот проект?', 'Как запускается программа?', 'Какие файлы здесь самые важные?'];
function useLoaded(active, url, snapshot) {
  const [state, setState] = useState({ data: null, error: '' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!active || state.data || !url) return;
    const controller = new AbortController();
    requestJson(withQuery(url, snapshot), { signal: controller.signal })
      .then(({ data }) => setState({ data, error: '' }))
      .catch((failure) => { if (!controller.signal.aborted) setState({ data: null, error: failure.message }); });
    return () => controller.abort();
  }, [active, url, attempt]);
  return { ...state, retry: () => { setState({ data: null, error: '' }); setAttempt(attempt + 1); } };
}

function startText(flow, guide) {
  const steps = flow?.steps ?? [];
  const entry = steps[0] ?? null;
  if (entry) {
    const main = steps.find((step) => step.depth === 1);
    const calls = [...new Set(steps.filter((step) => main && step.depth === 2 && step.caller === main.name).map((step) => `${step.name}()`))].slice(0, 3);
    return {
      kind: 'run', path: entry.path, url: entry.url,
      title: <>Программа запускается в <code>{baseName(entry.path)}</code></>,
      text: `${main ? `Дальше вызывается ${main.name}()${calls.length ? `, а он вызывает ${calls.join(', ')}` : ''}. ` : ''}Всего ${count(steps.length, 'шаг', 'шага', 'шагов')}, на каждом можно открыть код.`,
    };
  }
  const item = guide?.entry_points[0];
  if (item) {
    return { kind: 'guess', path: item.source.path, url: item.source.file_url, title: <>Скорее всего, запуск в <code>{baseName(item.source.path)}</code></>,
      text: 'Точную цепочку вызовов определить не удалось: смотрите файл и граф импортов.' };
  }
  return { kind: 'none', title: 'Единой точки запуска нет', text: 'Похоже на библиотеку: у неё нет одной последовательности запуска. Начните с главных файлов или с графа импортов.' };
}

export function Overview({ active, snapshot, urls, graph, roles, paths, selectCenter, openFile }) {
  const guideLoad = useLoaded(active, urls.guide, snapshot);
  const flowLoad = useLoaded(active, urls.flow, snapshot);
  const guide = guideLoad.data;
  const flow = flowLoad.data;
  // The guide is needed for the start only when the order of calls is empty.
  const failed = flowLoad.error ? flowLoad : !flow?.steps.length && guideLoad.error ? guideLoad : null;
  const waiting = !failed && (!flow || (!flow.steps.length && !guide));
  const stats = useMemo(() => repoStats(paths, roles), [paths, roles]);
  const importers = useMemo(() => importerCounts(graph), [graph]);
  const start = failed ? { title: 'Не удалось узнать, где запускается программа' } : waiting ? { title: 'Ищем, где запускается программа…' } : startText(flow, guide);
  const [owner, name] = snapshot.repository.includes('/') ? snapshot.repository.split('/').slice(-2) : ['', snapshot.repository];
  const central = (guide?.central_modules ?? []).slice(0, 3);

  return <section id="overview-content" className="overview-view" role="tabpanel" aria-labelledby="overview-mode-tab" hidden={!active} tabIndex={0}>
    <div className="overview-page">
      <header className="overview-head">
        <h2><span>{owner && `${owner}/`}</span>{name}</h2>
        <p className="overview-lead">{graph
          ? stats.modules
            ? `Python-проект: ${count(stats.modules, 'модуль', 'модуля', 'модулей')} кода${stats.tests ? ` и ${count(stats.tests, 'файл', 'файла', 'файлов')} с тестами` : ''}.`
            : 'В снимке нет Python-файлов, поэтому граф и ход выполнения недоступны.'
          : 'Разбираем структуру проекта…'}</p>
      </header>

      <section className="overview-start" aria-labelledby="overview-start-title">
        <div>
          <h3 id="overview-start-title" className="overview-eyebrow">С чего начать</h3>
          <p className="overview-start-title">{start.title}</p>
          {failed ? <p className="error" role="alert">{failed.error}</p> : <p className="overview-start-text">{start.text}</p>}
        </div>
        <div className="overview-actions">
          {stats.modules > 0 && <button className="command overview-primary" type="button" onClick={() => selectCenter('route')}>Пройти маршрут по проекту</button>}
          {failed && <button className="command" type="button" onClick={failed.retry}>Повторить</button>}
          {start.url && <button className="command" type="button" onClick={() => openFile(start.url)}>Открыть {baseName(start.path)}</button>}
        </div>
      </section>

      {central.length > 0 && <section className="overview-main" aria-labelledby="overview-main-title">
        <h3 id="overview-main-title" className="overview-eyebrow">Главные файлы</h3>
        <ul role="list">
          {central.map(({ source }) => {
            const role = roles.get(source.path);
            const used = importers.get(source.path) ?? 0;
            return <li key={source.file_url}>
              <a className="command overview-file" href={source.file_url} onClick={(event) => followLink(event, openFile)}>
                <code>{baseName(source.path)}</code>
                {role && <span className={`overview-role role-${role}`}><i className="role-dot" aria-hidden="true" />{ROLES[role].title}</span>}
                {used > 0 && <span className="overview-used">нужен {count(used, 'файлу', 'файлам', 'файлам')}</span>}
              </a>
            </li>;
          })}
        </ul>
      </section>}

      <div className="overview-ask">
        <span>Спросите ИИ:</span>
        {QUESTIONS.map((question) => <button key={question} className="command overview-chip" type="button" onClick={() => askAssistant(question)}>{question}</button>)}
      </div>
    </div>
  </section>;
}
