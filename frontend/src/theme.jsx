import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.jsx';

const THEMES = [
  { id: 'graphite', name: 'Графит', icon: 'contrast' },
  { id: 'dark', name: 'Тёмная', icon: 'moon' },
  { id: 'light', name: 'Светлая', icon: 'sun' },
];

function currentTheme() {
  const { theme, palette } = document.documentElement.dataset;
  if (theme !== 'dark') return 'light';
  return palette === 'graphite' ? 'graphite' : 'dark';
}

function applyTheme(id) {
  const root = document.documentElement;
  const scheme = id === 'light' ? 'light' : 'dark';
  root.dataset.theme = scheme;
  if (id === 'graphite') root.dataset.palette = id;
  else delete root.dataset.palette;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', scheme);
}

export function currentGraphTheme() {
  const fromRoot = document.documentElement.dataset.graphTheme;
  if (fromRoot === 'zed' || fromRoot === '70d3ef8') return fromRoot;
  let saved = document.cookie.match(/(?:^|; )codemap-graph-theme=(zed|70d3ef8)/)?.[1] ?? null;
  try {
    saved ??= localStorage.getItem('codemap-graph-theme');
  } catch {
    // Keep default when storage is unavailable.
  }
  return saved === '70d3ef8' ? '70d3ef8' : 'zed';
}

export function rememberGraphTheme(value) {
  const normalized = value === '70d3ef8' ? '70d3ef8' : 'zed';
  document.documentElement.dataset.graphTheme = normalized;
  document.cookie = `codemap-graph-theme=${normalized}; path=/; max-age=31536000; samesite=lax`;
  try {
    localStorage.setItem('codemap-graph-theme', normalized);
  } catch {
    // The cookie still keeps the choice.
  }
}

// Written twice: a cookie is shared by all ports of one address, so the choice survives the launcher taking another port.
function rememberTheme(id) {
  document.cookie = `codemap-theme=${id}; path=/; max-age=31536000; samesite=lax`;
  try {
    localStorage.setItem('codemap-theme', id);
  } catch {
    // The cookie still keeps the choice.
  }
}

export function ThemeToggle({ graphDemo = false, graphTheme = 'zed', onGraphTheme }) {
  const [theme, setTheme] = useState(currentTheme);
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);
  const graphOptions = [
    { key: 'zed', themeId: 'graphite', graphThemeId: 'zed', name: 'Серый', icon: 'contrast' },
    { key: '70d3ef8', themeId: 'graphite', graphThemeId: '70d3ef8', name: 'Графит', icon: 'contrast' },
    { key: 'dark', themeId: 'dark', graphThemeId: '70d3ef8', name: 'Тёмная', icon: 'moon' },
    { key: 'light', themeId: 'light', graphThemeId: '70d3ef8', name: 'Светлая', icon: 'sun' },
  ];
  const activeKey = graphDemo
    ? (theme === 'graphite' ? (graphTheme === 'zed' ? 'zed' : '70d3ef8') : theme)
    : theme;
  const current = graphDemo
    ? graphOptions.find((item) => item.key === activeKey) ?? graphOptions[0]
    : THEMES.find((item) => item.id === theme);

  useEffect(() => {
    if (!open) return;
    root.current.querySelector('[aria-pressed="true"]')?.focus();
    const outside = (event) => { if (!root.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  function choose(id, nextGraphTheme) {
    applyTheme(id);
    rememberTheme(id);
    setTheme(id);
    if (graphDemo && nextGraphTheme) {
      rememberGraphTheme(nextGraphTheme);
      onGraphTheme?.(nextGraphTheme);
    }
    close();
  }

  function keys(event) {
    if (!open) return;
    if (event.key === 'Escape') { event.stopPropagation(); close(); return; }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const options = [...root.current.querySelectorAll('.theme-option')];
    options[(options.indexOf(document.activeElement) + step + options.length) % options.length].focus();
  }

  const label = `Тема: ${current.name}`;
  return <div className="theme-switch" ref={root} onKeyDown={keys}
    onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <button ref={trigger} className="command theme-toggle" type="button" aria-label={label} title={label}
      aria-expanded={open} aria-controls="theme-menu" onClick={() => setOpen(!open)}>
      <Icon name={current.icon} />
    </button>
    <div id="theme-menu" className="theme-menu" role="group" aria-label="Тема оформления" hidden={!open}>
      {graphDemo
        ? graphOptions.map((item) => <button key={item.key} className="command theme-option" type="button"
          aria-pressed={item.key === activeKey} onClick={() => choose(item.themeId, item.graphThemeId)}>
          <Icon name={item.icon} /><span>{item.name}</span>
          {item.key === activeKey && <Icon name="check" className="theme-check" />}
        </button>)
        : THEMES.map((item) => <button key={item.id} className="command theme-option" type="button"
          aria-pressed={item.id === theme} onClick={() => choose(item.id)}>
          <Icon name={item.icon} /><span>{item.name}</span>
          {item.id === theme && <Icon name="check" className="theme-check" />}
        </button>)}
    </div>
  </div>;
}
