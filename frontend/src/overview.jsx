import { useEffect, useMemo, useState } from 'react';
import { followLink, requestJson, withQuery } from './api.js';
import { askAssistant } from './ask.js';
import { importerCounts, repoStats } from './repo-map.js';
import { plural, ROLES } from '../../codemap/static/dependency-layers.mjs';

const baseName = (path) => path.split('/').at(-1);
const count = (value, one, few, many) => `${value} ${plural(value, one, few, many)}`;
const QUESTIONS = ['С чего начать читать этот проект?', 'Как запускается программа?', 'Какие файлы здесь самые важные?'];
const ORDER = ['entry', 'middle', 'base', 'test', 'alone'];
const GROUPS = { entry: 'Запуск', middle: 'Логика', base: 'Основа', test: 'Тесты', alone: 'Сами по себе' };

function useLoaded(active, url, snapshot) {
  const [state, setState] = useState({ data: null, error: '' });
  useEffect(() => {
    if (!active || state.data || !url) return;
    const controller = new AbortController();
    requestJson(withQuery(url, snapshot), { signal: controller.signal })
      .then(({ data }) => setState({ data, error: '' }))
      .catch((failure) => { if (!controller.signal.aborted) setState({ data: null, error: failure.message }); });
    return () => controller.abort();
  }, [active, url]);
  return state.data;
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
  const guide = useLoaded(active, urls.guide, snapshot);
  const flow = useLoaded(active, urls.flow, snapshot);
  const stats = useMemo(() => repoStats(paths, roles), [paths, roles]);
  const importers = useMemo(() => importerCounts(graph), [graph]);
  const groups = useMemo(() => {
    const result = new Map(ORDER.map((role) => [role, []]));
    for (const [path, role] of roles) result.get(role).push(path);
    return ORDER.map((role) => [role, result.get(role)]).filter(([, list]) => list.length);
  }, [roles]);
  const start = startText(flow, guide);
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

      <ul className="overview-stats" aria-label="Размер проекта">
        <li><strong>{stats.files}</strong><span>{plural(stats.files, 'файл', 'файла', 'файлов')} в проекте</span></li>
        <li><strong>{stats.modules}</strong><span>{plural(stats.modules, 'модуль', 'модуля', 'модулей')} кода</span></li>
        <li><strong>{stats.tests}</strong><span>{plural(stats.tests, 'файл', 'файла', 'файлов')} с тестами</span></li>
      </ul>

      <div className="overview-grid">
        <section className="overview-start" aria-labelledby="overview-start-title">
          <h3 id="overview-start-title" className="overview-eyebrow">С чего начать</h3>
          <p className="overview-start-title">{start.title}</p>
          <p>{start.text}</p>
          <div className="overview-actions">
            {start.kind === 'run' && <button className="command overview-primary" type="button" onClick={() => selectCenter('flow')}>Смотреть ход выполнения</button>}
            {start.url && <button className="command" type="button" onClick={() => openFile(start.url)}>Открыть {baseName(start.path)}</button>}
            {start.kind !== 'run' && stats.modules > 0 && <button className="command" type="button" onClick={() => selectCenter('graph')}>Открыть граф</button>}
          </div>
        </section>

        <section className="overview-main" aria-labelledby="overview-main-title">
          <h3 id="overview-main-title" className="overview-eyebrow">Главные файлы</h3>
          {central.length > 0 ? <ul role="list">
            {central.map(({ source }) => {
              const role = roles.get(source.path);
              const used = importers.get(source.path) ?? 0;
              return <li key={source.file_url}>
                <a className="command overview-file" href={source.file_url} onClick={(event) => followLink(event, openFile)}>
                  <code>{baseName(source.path)}</code>
                  {role && <span className={`graph-role role-${role}`}>{ROLES[role].title}</span>}
                  {used > 0 && <span className="overview-used">нужен {count(used, 'файлу', 'файлам', 'файлам')}</span>}
                </a>
              </li>;
            })}
          </ul> : <p className="overview-muted">Центральных файлов пока нет: в проекте мало связей между модулями.</p>}
        </section>
      </div>

      {groups.length > 0 && <section className="overview-layers" aria-labelledby="overview-layers-title">
        <div className="overview-layers-head">
          <h3 id="overview-layers-title" className="overview-eyebrow">Как устроен проект</h3>
          <button className="command" type="button" onClick={() => selectCenter('graph')}>Открыть граф</button>
        </div>
        <ul className="overview-groups" role="list">
          {groups.map(([role, list]) => <li key={role} className={`overview-group role-${role}`}>
            <strong>{GROUPS[role]}:</strong>{' '}
            {list.slice(0, 3).map(baseName).join(', ')}{list.length > 3 ? ` и ещё ${list.length - 3}` : ''}
          </li>)}
        </ul>
      </section>}

      <div className="overview-ask">
        <span>Спросите ИИ:</span>
        {QUESTIONS.map((question) => <button key={question} className="command overview-chip" type="button" onClick={() => askAssistant(question)}>{question}</button>)}
      </div>
    </div>
  </section>;
}
