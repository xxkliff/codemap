import { useEffect, useRef, useState } from 'react';
import { requestJson } from './api.js';

// Which AI model answers: the site does not care, it only asks the server to use one or the other.
export function ModelSwitch({ url, placement = 'down', compact = false }) {
  const [status, setStatus] = useState(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const root = useRef(null);
  const trigger = useRef(null);

  async function load(method, body) {
    setBusy(true);
    setError('');
    try {
      const { data } = await requestJson(url, { method, body });
      setStatus(data);
    } catch (problem) { setError(problem.message); } finally { setBusy(false); }
  }

  useEffect(() => { if (url) load('GET'); }, [url]);
  useEffect(() => {
    if (!open) return;
    load('GET');
    const outside = (event) => { if (!root.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  if (!url) return null;
  const active = status?.providers.find((item) => item.id === status.active);
  return <div className={`model-switch${compact ? ' is-compact' : ''}`} data-placement={placement} ref={root} onKeyDown={(event) => {
    if (event.key === 'Escape' && open) { setOpen(false); trigger.current?.focus(); }
  }}>
    <button ref={trigger} className="command model-trigger" type="button" aria-expanded={open} aria-controls="model-menu"
      title="Какая модель отвечает на вопросы и описывает файлы" onClick={() => setOpen(!open)}>
      <i className="model-dot" data-ready={active ? String(active.ready) : undefined} aria-hidden="true" />
      {compact
        ? <span>{active ? (active.id === 'cloud' ? 'Облачная модель' : 'Локальная модель') : 'Модель…'}</span>
        : <><span className="model-label">Модель: </span><span>{active ? (active.id === 'cloud' ? 'облако' : 'локальная') : '…'}</span></>}
    </button>
    <div id="model-menu" className="model-menu" hidden={!open}>
      <p className="model-intro">Вопросы, планирование поиска, ИИ-карта и описания файлов работают одинаково с любой моделью.</p>
      {status?.providers.map((item) => <label key={item.id} className="model-option" data-ready={String(item.ready)}>
        <input type="radio" name="llm-provider" value={item.id} checked={status.active === item.id} disabled={busy}
          onChange={() => load('PUT', { provider: item.id })} />
        <span className="model-name">{item.title} <code>{item.model}</code></span>
        <span className="model-detail">{item.ready ? 'Готова. ' : 'Не готова. '}{item.detail}</span>
      </label>)}
      {status && <label className="model-thorough">
        <input type="checkbox" checked={status.thorough} disabled={busy}
          onChange={(event) => load('PUT', { thorough: event.target.checked })} />
        <span className="model-name">Подробный режим</span>
        <span className="model-detail">Планирование поиска и длинные ответы с памятью диалога. Точнее, но на локальной модели заметно медленнее.</span>
      </label>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </div>;
}
