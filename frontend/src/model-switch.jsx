import { useEffect, useRef, useState } from 'react';
import { requestJson } from './api.js';
import { Icon, ModelLogo } from './icons.jsx';

const REFRESH_MS = 3000; // while something is awaited: a sign-in or a model that is not ready
const CALM_MS = 30000; // every check starts the programs of the subscriptions, so a ready model is asked about rarely
const awaited = (status) => !status?.providers.find((item) => item.id === status.active)?.ready
  || status.providers.some((item) => item.state === 'signing_in');
const SHORT_NAMES = { cloud: 'облако', local: 'локальная' };
// Addresses to pick from; any other OpenAI-compatible service is typed in by hand.
const SERVICES = [
  { name: 'OpenAI', url: 'https://api.openai.com/v1', keys: 'https://platform.openai.com/api-keys' },
  { name: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', keys: 'https://aistudio.google.com/apikey' },
  { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', keys: 'https://openrouter.ai/keys' },
  { name: 'DeepSeek', url: 'https://api.deepseek.com', keys: 'https://platform.deepseek.com/api_keys' },
  { name: 'Mistral', url: 'https://api.mistral.ai/v1', keys: 'https://console.mistral.ai/api-keys' },
  { name: 'Groq', url: 'https://api.groq.com/openai/v1', keys: 'https://console.groq.com/keys' },
];

// Which AI model answers: the site does not care, it only asks the server to use one or the other.
export function useModel(url, visible) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(null);
  const [thoroughPending, setThoroughPending] = useState(null);
  const [offline, setOffline] = useState(false);
  const channel = useRef(null);
  const latest = useRef(0);
  const calm = useRef(false);
  const checked = useRef(0);

  // onError: where a form shows the refusal itself, next to its fields.
  async function change(method, body, target = url, onError = setError) {
    const request = ++latest.current;
    setBusy(true);
    setThoroughPending(body.thorough ?? null);
    setPending(method === 'PUT' ? body.provider ?? null : null);
    setError('');
    setNote('');
    try {
      const { data } = await requestJson(target, { method, body });
      if (request === latest.current) { setStatus(data); calm.current = !awaited(data); }
      setNote(data.note ?? '');
      channel.current?.postMessage('changed');
      return true;
    } catch (problem) { onError(problem.message); return false; } finally { setBusy(false); setPending(null); setThoroughPending(null); }
  }

  // A background refresh never overwrites the answer to a later click.
  async function refresh() {
    const request = latest.current;
    checked.current = Date.now();
    try {
      const { data } = await requestJson(url);
      if (request !== latest.current) return;
      setStatus(data);
      setOffline(false);
      calm.current = !awaited(data);
    } catch { setOffline(true); calm.current = false; /* the next refresh tries again */ }
  }

  useEffect(() => {
    if (!url) return;
    refresh();
    channel.current = new BroadcastChannel('codemap-llm');
    channel.current.onmessage = refresh;
    window.addEventListener('focus', refresh);
    return () => { channel.current.close(); window.removeEventListener('focus', refresh); };
  }, [url]);
  useEffect(() => {
    if (!url || !visible) return;
    let timer;
    let stopped = false;
    const poll = async () => {
      if (!document.hidden && !(calm.current && Date.now() - checked.current < CALM_MS)) await refresh();
      if (!stopped) timer = setTimeout(poll, REFRESH_MS);
    };
    poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [visible, url]);

  return { status, busy, pending, thoroughPending, offline, error, note, change, refresh };
}

// Folding a block at the very bottom makes the page shorter, and the browser drags the whole page down to the new end:
// the folding itself is not seen. So the lost height is kept as empty room below and given back as the reader scrolls up.
const FOLD_MS = 240;  // the same as in style.css
const heldRoom = (scroller) => parseFloat(scroller.style.getPropertyValue('--held-room')) || 0;

function releaseRoom(scroller) {
  const held = heldRoom(scroller);
  const contentEnd = scroller.scrollHeight - held;
  const needed = scroller.scrollTop ? Math.min(held, Math.max(0, scroller.scrollTop + scroller.clientHeight - contentEnd)) : 0;
  if (needed) scroller.style.setProperty('--held-room', `${needed}px`);
  else scroller.style.removeProperty('--held-room');
}
const releaseOnScroll = (event) => { if (heldRoom(event.currentTarget)) releaseRoom(event.currentTarget); };

// A block that unfolds under its button. keep: a press outside must not close it.
function useFoldout(field, { request, busy, keep }) {
  const [open, setOpen] = useState(false);
  const details = useRef(null);
  const focusDue = useRef(false);

  // Watches the attribute, not the clicks: a block is also closed by its neighbour, Escape or a press outside.
  useEffect(() => {
    const block = details.current;
    const scroller = block.closest('.start-screen, .model-menu');
    let timer;
    const observer = new MutationObserver(() => {
      if (!block.open) scroller.style.setProperty('--held-room', `${heldRoom(scroller) + block.querySelector('form').offsetHeight + 16}px`);
      clearTimeout(timer);
      timer = setTimeout(() => releaseRoom(scroller), FOLD_MS + 60);
    });
    observer.observe(block, { attributeFilter: ['open'] });
    scroller.addEventListener('scroll', releaseOnScroll);
    return () => { observer.disconnect(); clearTimeout(timer); scroller.removeEventListener('scroll', releaseOnScroll); };
  }, []);

  // A click on the card that is not connected yet leads straight to the form.
  useEffect(() => { if (request) details.current.open = true; }, [request]);
  useEffect(() => {
    if (!open || busy || !focusDue.current) return;
    const frame = requestAnimationFrame(() => {
      focusDue.current = false;
      const fields = [...details.current.querySelectorAll(`[name=${field}]`)];
      (fields.find((item) => item.checked) ?? fields[0]).focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, busy]);
  // A press outside closes an untouched form; one with typed values stays, so nothing is lost by a stray click.
  useEffect(() => {
    if (!open || keep) return;
    const outside = (event) => { if (!details.current?.contains(event.target)) details.current.open = false; };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open, keep]);

  function close() {
    details.current.open = false;
    details.current.querySelector('summary').focus();
  }
  return { close, bind: {
    className: 'model-key', ref: details,
    onToggle: (event) => {
      focusDue.current = event.currentTarget.open;
      setOpen(event.currentTarget.open);
    },
    onKeyDown: (event) => {
      if (event.key !== 'Escape' || !details.current.open) return;
      event.stopPropagation();  // the menu around the block stays open
      close();
    },
  } };
}

const EFFORT_NAMES = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'XHigh', max: 'Max' };

function Chips({ legend, name, items, value, onPick }) {
  return <fieldset>
    <legend>{legend}</legend>
    <div className="model-chips">{items.map(([id, title]) => <label key={id} className="model-chip">
      <input type="radio" name={name} value={id} checked={value === id} onChange={() => onPick(id)} /><span>{title}</span></label>)}</div>
  </fieldset>;
}

// A native range does the work (drag, press on the rail, arrow keys); what is seen is drawn over it and can move smoothly.
function EffortSlider({ id, levels, value, onPick }) {
  const at = Math.max(0, levels.indexOf(value));
  const last = Math.max(1, levels.length - 1);
  return <div className="model-effort" style={{ '--at': at / last }}>
    <label htmlFor={id}>Effort</label>
    <div className="effort-slider">
      <input id={id} type="range" min="0" max={levels.length - 1} step="1" value={at} aria-valuetext={EFFORT_NAMES[value]}
        onChange={(event) => onPick(levels[event.target.valueAsNumber])} />
      <div className="effort-rail" aria-hidden="true">
        <i className="effort-fill" />
        {levels.map((level, index) => <i key={level} className="effort-stop" data-passed={index <= at ? '' : undefined} style={{ insetInlineStart: `${100 * index / last}%` }} />)}
        <i className="effort-thumb" />
      </div>
    </div>
    <output key={value} htmlFor={id}>{EFFORT_NAMES[value]}</output>
  </div>;
}

// Model and effort of a subscription: every press is applied at once, there is nothing to confirm.
function SubscriptionOptions({ item, change, url }) {
  const [picked, setPicked] = useState(null);
  const fold = useFoldout(`${item.id}-model`, {});
  const timer = useRef();
  const { models } = item.options;
  const { model, effort } = picked ?? item.options;
  const current = models.find((entry) => entry.id === model);

  // delay: the slider passes several levels on its way, only the one it stops at is sent.
  function pick(next, delay = 0) {
    const choice = { model, effort, ...next };
    const { efforts, effort: usual } = models.find((entry) => entry.id === choice.model);
    if (!efforts.includes(choice.effort)) choice.effort = usual;
    setPicked(choice);
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      await change('POST', { provider: item.id, ...choice }, url);
      setPicked((latest) => (latest === choice ? null : latest));
    }, delay);
  }

  return <details {...fold.bind} name="subscription-options">
    <summary className="command"><span>Модель и effort</span><Icon name="chevron" /></summary>
    <form onSubmit={(event) => event.preventDefault()} aria-busy={picked ? true : undefined}>
      <button className="command model-close" type="button" aria-label={`Закрыть настройки ${item.title}`} title="Закрыть (Esc)" onClick={fold.close}><Icon name="close" /></button>
      <Chips legend="Модель" name={`${item.id}-model`} items={models.map((entry) => [entry.id, entry.title])} value={model} onPick={(id) => pick({ model: id })} />
      <EffortSlider id={`${item.id}-effort`} levels={current.efforts} value={effort} onPick={(level) => pick({ effort: level }, 350)} />
    </form>
  </details>;
}

function ServiceForm({ item, busy, change, urls, request }) {
  const [service, setService] = useState(null);
  const [address, setAddress] = useState(null);
  const [model, setModel] = useState(null);
  const [key, setKey] = useState('');
  const [keyShown, setKeyShown] = useState(false);
  const [models, setModels] = useState([]);
  const [working, setWorking] = useState('');
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const modelField = useRef(null);
  const keyField = useRef(null);
  // Until a field is touched it shows what is connected now.
  const chosen = service ?? (item.base_url ? SERVICES.find((entry) => entry.url === item.base_url)?.url ?? 'other' : '');
  const baseUrl = chosen === 'other' ? address ?? item.base_url : chosen;
  const keys = SERVICES.find((entry) => entry.url === chosen)?.keys;
  const keySaved = item.ready && baseUrl === item.base_url;
  const body = { base_url: baseUrl, key, model: model ?? item.model };
  const touched = service !== null || address !== null || model !== null || key !== '';

  const fold = useFoldout('service', { request, busy, keep: touched || !!working });
  useEffect(() => { if (models.length) modelField.current.focus(); }, [models]);
  useEffect(() => { if (problem) keyField.current.focus(); }, [problem]);

  function close() {
    setKeyShown(false);
    fold.close();
  }

  function pickService(url) {
    setService(url);
    setAddress('');
    setModel('');
    setKey('');
    setModels([]);
    setMessage('');
    setProblem('');
  }

  async function showModels() {
    setProblem('');
    setMessage('');
    setWorking('models');
    try {
      const { data } = await requestJson(urls.llmModels, { method: 'POST', body });
      setModels(data);
      setMessage(`Моделей: ${data.length}. Выберите в списке поля или начните вводить имя.`);
    } catch (error) { setProblem(error.message); } finally { setWorking(''); }
  }

  async function save(event) {
    event.preventDefault();
    setProblem('');
    setMessage('');
    setWorking('save');
    const saved = await change('POST', body, urls.llmService, setProblem);
    setWorking('');
    if (!saved) return;
    setService(null);
    setAddress(null);
    setModel(null);
    setKey('');
    setModels([]);
    close();
  }

  const progress = { models: 'Загружаем список моделей…', save: 'Отправляем модели пробный запрос…' }[working] ?? message;
  return <details {...fold.bind}>
    <summary className="command"><span>{item.ready ? 'Изменить сервис или ключ' : 'Подключить по ключу API'}</span><Icon name="chevron" /></summary>
    <form onSubmit={save} aria-busy={working ? true : undefined}>
      <button className="command model-close" type="button" aria-label="Закрыть форму подключения" title="Закрыть (Esc)" onClick={close}><Icon name="close" /></button>
      <fieldset disabled={busy || !!working}>
        <legend>Сервис</legend>
        <div className="model-chips">
          {[...SERVICES, { name: 'Другой', url: 'other' }].map((entry) => <label key={entry.url} className="model-chip">
            <input type="radio" name="service" value={entry.url} required checked={chosen === entry.url} onChange={() => pickService(entry.url)} />
            <span>{entry.name}</span></label>)}
        </div>
      </fieldset>
      <fieldset disabled={!chosen || busy || !!working}>
        <label className="model-choice"><span>Адрес API</span>
          <input name="address" type="url" required maxLength={300} spellCheck={false} readOnly={chosen !== 'other'}
            placeholder={chosen ? 'https://…/v1' : 'Сначала выберите сервис'} value={baseUrl} onChange={(event) => setAddress(event.target.value)} /></label>
        <div className="model-choice">
          <span><label htmlFor="llm-key">Ключ API</label>{keys && <a href={keys} target="_blank" rel="noreferrer">Где взять ключ</a>}</span>
          <div className="model-secret">
            <input id="llm-key" name="key" ref={keyField} type={keyShown ? 'text' : 'password'} autoComplete="new-password" spellCheck={false} maxLength={300}
              required={!keySaved} placeholder={keySaved ? 'Уже сохранён' : ''} value={key} onChange={(event) => setKey(event.target.value)} />
            <button className="command" type="button" aria-pressed={keyShown} aria-label="Показать ключ" title={keyShown ? 'Скрыть ключ' : 'Показать ключ'}
              onClick={() => setKeyShown(!keyShown)}><Icon name="eye" /></button>
          </div>
        </div>
        <label className="model-choice"><span>Модель</span>
          <input name="model" ref={modelField} list="llm-models" required maxLength={200} spellCheck={false} autoComplete="off" placeholder="Имя модели"
            value={body.model} onChange={(event) => setModel(event.target.value)} /></label>
        <datalist id="llm-models">{models.map((name) => <option key={name} value={name} />)}</datalist>
        <div className="model-foot">
          <div className="model-actions">
            <button className="command" type="button" disabled={!baseUrl || !(key || keySaved)} onClick={showModels}>Показать модели</button>
            <button className="import-button" type="submit">Подключить</button>
          </div>
          <div className="model-result">
            <p className="model-note" role="status">{progress}</p>
            {problem && <p className="error" role="alert">{problem}</p>}
          </div>
        </div>
      </fieldset>
    </form>
  </details>;
}

function ModelOptions({ model, urls }) {
  const { status, busy, pending, thoroughPending, offline, error, note, change } = model;
  const [keyRequest, setKeyRequest] = useState(0);
  const subscriptionTitle = <p id="model-subscription" className="model-name">Ваша подписка, без ключа API</p>;
  // The tick answers to the press at once; the bar below shows that the server is still saving it.
  const thorough = <label className="model-thorough" data-pending={thoroughPending === null ? undefined : ''}>
    <input type="checkbox" checked={thoroughPending ?? status?.thorough ?? false} aria-disabled={busy || !status}
      onChange={(event) => { if (!busy && status) change('PUT', { thorough: event.target.checked }); }} />
    <span className="model-name">Подробный режим</span>
    <span className="model-detail">Планирование поиска и длинные ответы с памятью диалога. Точнее, но на локальной модели заметно медленнее.</span>
  </label>;
  // The same places as below, so nothing moves when the answer comes; the widths are those of the buttons under the cards.
  const blank = (button) => <div className="model-account" aria-hidden="true">
    <div className="model-skeleton"><i /><i /><i /></div>
    {button && <div className="model-skeleton-button" style={{ inlineSize: button }} />}
  </div>;
  if (!status) return <>
    {blank('12.625rem')}{blank()}
    <div className="model-group">{subscriptionTitle}{blank('8.4375rem')}{blank('8.4375rem')}</div>
    {thorough}
    <p className={offline ? 'model-note' : 'sr-only'} role="status">{offline ? 'Сервер CodeMap не отвечает. Пробуем ещё раз…' : 'Проверяем, какие модели готовы…'}</p>
  </>;
  const account = (item) => <div key={item.id} className="model-account">
    <label className="model-option" data-ready={String(item.ready)} data-pending={pending === item.id ? '' : undefined}
      onClick={(event) => {
        // detail is 0 when the arrow keys move the choice: they must not be thrown into the form
        if (item.id === 'cloud' && !item.ready && event.detail) setKeyRequest((count) => count + 1);
      }}>
      {/* Not disabled while the server works: a disabled field would lose the focus of the keyboard */}
      <input type="radio" name="llm-provider" value={item.id} checked={status.active === item.id} aria-disabled={busy}
        onChange={() => { if (!busy) change('PUT', { provider: item.id }); }} />
      <span className="model-name">{item.title} {item.model && <code>{item.model}</code>}</span>
      <ModelLogo id={item.id} />
      <span className="model-detail"><span>{item.ready ? 'Готова. ' : 'Не готова. '}{item.detail}</span>{pending === item.id && <span>Переключаем…</span>}</span>
    </label>
    {item.id === 'cloud' && <ServiceForm {...{ item, busy, change, urls }} request={keyRequest} />}
    {item.models?.length > 0 && <label className="model-choice model-installed"><span>Модель Ollama</span>
      <select disabled={busy} value={item.ready ? item.models.find((name) => name === item.model || name === `${item.model}:latest`) : ''}
        onChange={(event) => change('PUT', { provider: 'local', local_model: event.target.value })}>
        {!item.ready && <option value="" disabled>Выберите модель</option>}
        {item.models.map((name) => <option key={name}>{name}</option>)}
      </select></label>}
    {item.ready && item.options && <SubscriptionOptions {...{ item, change }} url={urls.llmOptions} />}
    {item.state === 'missing' && <a className="command" href={item.install_url} target="_blank" rel="noreferrer">Как установить {item.model}</a>}
    {['signed_out', 'signing_in'].includes(item.state) && <button className="command" type="button" disabled={busy}
      onClick={() => change('POST', { provider: item.id }, urls.llmLogin)}>
      {item.state === 'signing_in' ? 'Открыть вход ещё раз' : `Войти в ${item.title}`}</button>}
  </div>;
  const subscriptions = status.providers.filter((item) => item.kind === 'subscription');
  return <>
    {status.providers.filter((item) => item.kind !== 'subscription').map(account)}
    {subscriptions.length > 0 && <div className="model-group" role="group" aria-labelledby="model-subscription">
      {subscriptionTitle}
      {subscriptions.map(account)}
      <p className="model-detail" role="status">{subscriptions.some((item) => item.state === 'signing_in') ? 'Ждём вход в браузере…' : ''}</p>
    </div>}
    {thorough}
    <p className="model-note" role="status">{note}</p>
    {error && <p className="error" role="alert">{error}</p>}
  </>;
}

export function ModelPicker({ urls }) {
  const model = useModel(urls?.llm, true);
  if (!urls?.llm) return null;
  return <section className="start-model" aria-labelledby="start-model-title">
    <h2 id="start-model-title">Какая модель отвечает</h2>
    <ModelOptions model={model} urls={urls} />
  </section>;
}

export function ModelSwitch({ urls, model, compact = false }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);

  useEffect(() => {
    if (!open) return;
    const menu = root.current.querySelector('.model-menu');
    const outside = (event) => { if (!root.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      menu.style.removeProperty('--held-room');
    };
  }, [open]);

  if (!urls?.llm) return null;
  const active = model.status?.providers.find((item) => item.id === model.status.active);
  return <div className="model-switch" ref={root} onKeyDown={(event) => {
    if (event.key === 'Escape' && open) { setOpen(false); trigger.current?.focus(); }
  }}>
    <button ref={trigger} id="workspace-model-settings" className="command model-trigger" type="button" aria-expanded={open} aria-controls="model-menu"
      aria-label={compact ? 'Настройки моделей' : undefined}
      title="Какая модель отвечает на вопросы и описывает файлы" onClick={() => setOpen(!open)}>
      <i className="model-dot" data-ready={active ? String(active.ready) : undefined} aria-hidden="true" />
      {compact ? <Icon name="settings" /> : <>
        <span className="model-label">Модель: </span><span>{active ? (SHORT_NAMES[active.id] ?? active.title) : '…'}</span>
      </>}
    </button>
    <div id="model-menu" className="model-menu" hidden={!open}>
      <p className="model-intro">Вопросы, планирование поиска, ИИ-карта и описания файлов работают одинаково с любой моделью.</p>
      <ModelOptions model={model} urls={urls} />
    </div>
  </div>;
}
