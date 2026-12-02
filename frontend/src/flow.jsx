import { useEffect, useRef, useState } from 'react';
import { requestJson, withQuery } from './api.js';
import { highlightPython } from '../../codemap/static/edge-code.mjs';

const KINDS = { entry: 'запуск', function: 'функция', class: 'класс', method: 'метод' };

const baseName = (path) => path.split('/').at(-1);
const steps = (count) => {
  const last = count % 10;
  const tail = count % 100;
  if (tail > 10 && tail < 20) return `${count} шагов`;
  if (last === 1) return `${count} шаг`;
  return last >= 2 && last <= 4 ? `${count} шага` : `${count} шагов`;
};

function stepTitle(step) {
  if (step.kind === 'entry') return step.name === '<запуск>' ? `Запуск файла ${baseName(step.path)}` : `${step.name}()`;
  return step.kind === 'class' ? step.name : `${step.name}()`;
}

const SHOWN = 45;

function Code({ step, children, linesUrl, snapshot, openFile, goTo }) {
  const [state, setState] = useState({ lines: null, error: '' });
  const [all, setAll] = useState(false);
  const block = useRef(null);
  useEffect(() => {
    const row = block.current?.querySelector('.is-call');
    if (row) block.current.scrollTop = Math.max(0, row.offsetTop - 2 * row.offsetHeight);
  }, [state.lines]);
  useEffect(() => {
    const controller = new AbortController();
    requestJson(withQuery(linesUrl, { path: step.path, start: step.start, end: step.end }), { signal: controller.signal })
      .then(({ data }) => setState({ lines: data, error: '' }))
      .catch((failure) => { if (!controller.signal.aborted) setState({ lines: null, error: failure.message }); });
    return () => controller.abort();
  }, [step.path, step.start, step.end]);

  const calls = new Map();
  for (const child of children) if (child.caller_path === step.path) calls.set(child.call_line, [...(calls.get(child.call_line) ?? []), child]);
  const data = state.lines;
  const limit = all ? Infinity : SHOWN;
  const rows = data ? data.lines.slice(0, limit) : [];
  return <div className="flow-code" role="region" aria-label={`Код шага ${step.index}`}>
    <p className="flow-code-head">
      <span>Выполняется: <code>{baseName(step.path)}</code>, строки {step.start}–{step.end}</span>
      <button className="graph-link" type="button" onClick={() => openFile(step.url)}>Открыть файл</button>
    </p>
    {step.call_url && <p className="flow-caller">
      Вызвано из {step.caller === 'запуск' ? 'запуска файла' : `${step.caller}()`}:{' '}
      <button className="graph-link" type="button" onClick={() => openFile(step.call_url)}>{baseName(step.caller_path)}, стр. {step.call_line}</button>
    </p>}
    {state.error && <p className="error" role="alert">{state.error}</p>}
    {!data && !state.error && <p className="loading">Загружаем код…</p>}
    {data && <div className="code-block" ref={block}>
      {rows.map((text, index) => {
        const number = data.start + index;
        const next = calls.get(number);
        return <div key={number} className={`code-row${next ? ' is-call' : ''}`}>
          <span className="code-ln">{number}</span>
          <code className="code-text">{highlightPython(text).map((part, at) => (part.kind
            ? <span key={at} className={`syntax-${part.kind}`}>{part.text}</span> : part.text))}{text ? '' : ' '}</code>
          {next && <span className="flow-calls">{next.map((child) => <button key={child.index} className="flow-goto" type="button" onClick={() => goTo(child.index)}>
            дальше: шаг {child.index}, {child.kind === 'class' ? child.name : `${child.name}()`}</button>)}</span>}
        </div>;
      })}
      {data.lines.length > SHOWN && <button className="graph-link flow-more" type="button" onClick={() => setAll(!all)}>
        {all ? 'Показать меньше' : `Показать все ${data.lines.length} строк`}</button>}
      {data.truncated && all && <p className="flow-note">Показаны первые строки: функция очень длинная.</p>}
    </div>}
  </div>;
}

function Step({ step, open, dim, toggle, children, ...rest }) {
  return <li id={`flow-step-${step.index}`} className={`flow-step flow-${step.kind}${step.repeated ? ' is-repeated' : ''}${open ? ' is-open' : ''}${dim ? ' is-dim' : ''}`} style={{ '--depth': step.depth }}>
    <span className="flow-number" aria-hidden="true">{step.index}</span>
    <div className="flow-card">
      <button className="flow-open" type="button" aria-expanded={open} onClick={toggle}
        aria-label={`Шаг ${step.index}: ${stepTitle(step)}, ${step.path}, строки ${step.start}–${step.end}. ${open ? 'Скрыть' : 'Показать'} код`}>
        <span className="flow-title">
          <code className="flow-name">{stepTitle(step)}</code>
          <span className="flow-kind">{KINDS[step.kind] ?? step.kind}</span>
          {step.repeated && <span className="flow-again">уже был выше</span>}
        </span>
        <span className="flow-where" title={`${step.path}, строки ${step.start}–${step.end}`}>{baseName(step.path)}:{step.start}–{step.end}</span>
        <span className="flow-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
        {step.doc && <span className="flow-doc">{step.doc}</span>}
      </button>
      {open && <Code step={step} children={children} {...rest} />}
    </div>
  </li>;
}

function FilesOnPath({ steps, roles, focus, setFocus }) {
  const files = [];
  for (const step of steps) {
    const found = files.find((item) => item.path === step.path);
    if (found) found.count += 1; else files.push({ path: step.path, count: 1 });
  }
  return <section className="flow-files" aria-labelledby="flow-files-title">
    <h3 id="flow-files-title" className="overview-eyebrow">Файлы в этом пути</h3>
    <ul role="list">
      {files.map(({ path, count }) => {
        const role = roles.get(path);
        return <li key={path}>
          <button className="command flow-file" type="button" aria-pressed={focus === path} title={path} onClick={() => setFocus(focus === path ? '' : path)}>
            <i className={role ? `role-dot role-${role}` : 'role-dot'} aria-hidden="true" />
            <span>{baseName(path)}</span>
            <span className="flow-file-count" title={`Шагов в этом файле: ${count}`}>{count}</span>
          </button>
        </li>;
      })}
    </ul>
    <p className="flow-hint">Нажмите на файл, чтобы выделить его шаги.</p>
  </section>;
}

export function ExecutionFlow({ active, snapshot, urls, openFile, roles }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [entry, setEntry] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState(() => new Set());
  const [focus, setFocus] = useState('');
  const loaded = useRef(null);
  const navigation = useRef(openFile);
  navigation.current = openFile;

  useEffect(() => {
    const key = `${entry}#${attempt}`;
    if (!active || loaded.current === key) return;
    loaded.current = key;
    const controller = new AbortController();
    setPending(true);
    setError('');
    requestJson(withQuery(urls.flow, { ...snapshot, entry: entry || undefined }), { signal: controller.signal })
      .then(({ data }) => { setData(data); setOpened(new Set()); setFocus(''); })
      .catch((failure) => { if (!controller.signal.aborted) { setError(failure.message); loaded.current = null; } })
      .finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [active, entry, attempt]);

  const open = (url) => navigation.current(url);
  const toggle = (index) => setOpened((current) => {
    const next = new Set(current);
    if (!next.delete(index)) next.add(index);
    return next;
  });
  const goTo = (index) => {
    setOpened((current) => new Set(current).add(index));
    requestAnimationFrame(() => document.getElementById(`flow-step-${index}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  };
  const entries = data?.entries ?? [];

  return <section id="flow-content" className="flow-view center-flow" role="tabpanel" aria-labelledby="flow-mode-tab" hidden={!active} tabIndex={0}>
    <header className="flow-head">
      <div>
        <h2>Что запускается и в каком порядке</h2>
        <p className="flow-lead">
          {data?.steps.length
            ? <>Читайте сверху вниз. Нажмите на шаг — под ним откроется выполняемый код. Отступ показывает вложенность вызова. {steps(data.steps.length)}.</>
            : 'Показываем, какие функции вызываются, начиная с точки входа.'}
        </p>
      </div>
    </header>
    <div className="flow-layout">
      {data?.steps.length > 0 && <aside className="flow-side">
        <section aria-labelledby="flow-entry-title">
          <h3 id="flow-entry-title" className="overview-eyebrow">Точка входа</h3>
          {entries.length > 1
            ? <select id="flow-entry" aria-labelledby="flow-entry-title" value={data.entry} onChange={(event) => setEntry(event.target.value)}>
              {entries.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            : <code className="flow-entry-name">{entries[0]?.label ?? baseName(data.steps[0].path)}</code>}
        </section>
        <FilesOnPath steps={data.steps} roles={roles} focus={focus} setFocus={setFocus} />
      </aside>}
      <div className="flow-body">
        <p className="loading flow-status" role="status">{pending ? 'Разбираем код…' : ''}</p>
        {error && <><p className="error" role="alert">{error}</p>
          <button className="command graph-retry" type="button" onClick={() => setAttempt(attempt + 1)}>Повторить</button></>}
        {data && !data.steps.length && !pending && <div className="flow-empty">
          <p><strong>Точку входа не нашли.</strong></p>
          <p>Мы ищем блок <code>if __name__ == "__main__"</code>, файл <code>__main__.py</code> или функцию <code>main()</code> в файлах
            <code>main.py</code>, <code>cli.py</code>, <code>app.py</code>. Если проект — библиотека, у него нет одной последовательности запуска:
            смотрите вкладку «Граф».</p>
        </div>}
        {data?.steps.length > 0 && <ol className="flow-list" aria-label="Порядок выполнения">
          {data.steps.map((step) => <Step key={step.index} step={step} open={opened.has(step.index)} dim={Boolean(focus) && step.path !== focus} toggle={() => toggle(step.index)}
            children={data.steps.filter((item) => item.caller_path && item.caller === (step.name === '<запуск>' ? 'запуск' : step.name) && item.index > step.index && item.depth === step.depth + 1)}
            linesUrl={data.lines_url} snapshot={snapshot} openFile={open} goTo={goTo} />)}
        </ol>}
        {data?.truncated && <p className="flow-note">Цепочка длинная, показали первые шаги. Откройте нужную функцию и смотрите её вызовы в коде.</p>}
        {data?.steps.length > 0 && <p className="flow-note">Показаны только вызовы функций и классов этого проекта. Вызовы библиотек и встроенных функций пропущены,
          а порядок определён по тексту кода: ветвления и циклы здесь не различаются.</p>}
      </div>
    </div>
  </section>;
}
