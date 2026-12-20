const paths = {
  chevron: 'm6 4 4 4-4 4',
  folder: 'M1.75 5a1 1 0 0 1 1-1h3l1.5 1.5h6a1 1 0 0 1 1 1v5.75a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1Z',
  file: 'M4 2h5l3 3v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1Z M9 2v3h3 M5.5 8h4 M5.5 10.5h4',
  copy: 'M4 10H3.5a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1H9a1 1 0 0 1 1 1V4',
  check: 'm3.25 8.25 3.2 3.2 6.3-6.3',
  panel: 'M9.5 3v10',
  external: 'M9 3h4v4 M13 3 7 9 M6.5 3.75H4a1 1 0 0 0-1 1V12a1 1 0 0 0 1 1h7.25a1 1 0 0 0 1-1V9.5',
  minus: 'M3.5 8h9',
  close: 'M4 4l8 8M12 4l-8 8',
  plus: 'M3.5 8h9M8 3.5v9',
  help: 'M6.25 6.1A1.9 1.9 0 0 1 8 5a1.8 1.8 0 0 1 .6 3.5c-.4.2-.6.5-.6.9 M8 11.3v.01',
  reset: 'M3.5 8a4.5 4.5 0 1 0 1.4-3.25 M3.25 2.5v2.5h2.5',
  moon: 'M13.8 9.4A5.9 5.9 0 0 1 6.6 2.2a6 6 0 1 0 7.2 7.2Z',
  sun: 'M10.75 8a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0ZM8 2v1.25m0 9.5V14M2 8h1.25m9.5 0H14M3.75 3.75l.9.9m6.7 6.7.9.9m-8.5 0 .9-.9m6.7-6.7.9-.9',
  chevronDown: 'm4.5 6.25 3.5 3.5 3.5-3.5',
  fit: 'M2.5 5.75V3.5a1 1 0 0 1 1-1h2.25M10.25 2.5h2.25a1 1 0 0 1 1 1v2.25M13.5 10.25v2.25a1 1 0 0 1-1 1h-2.25M5.75 13.5H3.5a1 1 0 0 1-1-1v-2.25',
  hash: 'M6.25 3 4.75 13M11.25 3l-1.5 10M3 6h10.25M2.75 10H13',
  list: 'M5.5 4.25h7.5M5.5 8h7.5M5.5 11.75h7.5M3 4.25h.01M3 8h.01M3 11.75h.01',
  arrowUp: 'M8 12.5v-9M4.25 7.25 8 3.5l3.75 3.75',
  arrowRight: 'M3.5 8h9M8.75 4.25 12.5 8l-3.75 3.75',
  cloud: 'M4.75 11.75h6.75a2.5 2.5 0 0 0 .45-4.96 3.5 3.5 0 0 0-6.75-.74A2.25 2.25 0 0 0 4.75 11.75Z',
  diamond: 'M8 2.5 13 8l-5 5.5L3 8 8 2.5Z',
  mode: 'M8 3.25a4.75 4.75 0 1 0 0 9.5 4.75 4.75 0 0 0 0-9.5Z',
  settings: 'M8 5.75a2.25 2.25 0 1 0 0 4.5 2.25 2.25 0 0 0 0-4.5ZM8 2.25v1.35M8 12.4v1.35M3.93 3.93l.95.95M11.12 11.12l.95.95M2.25 8h1.35M12.4 8h1.35M3.93 12.07l.95-.95M11.12 4.88l.95-.95',
  sliders: 'M2.5 4.25h7.25M12.25 4.25h1.25M2.5 8h2.25M7.25 8h6.25M2.5 11.75h6.25M11.25 11.75h2.25',
  refresh: 'M13 8a5 5 0 1 1-1.35-3.42M13 2.5v2.6h-2.6',
  code: 'M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3',
  textSearch: 'M2.5 4.25h11M2.5 8h6M2.5 11.75h4.5',
  layers: 'M8 2.25 2.25 5.5 8 8.75l5.75-3.25L8 2.25ZM2.25 8.5 8 11.75l5.75-3.25M2.25 11.25 8 14.25l5.75-3',
  network: 'M8 4.75v2.5M8 7.25 4 10.5M8 7.25l4 3.25',
  sparkles: 'M8 2.25 9.2 6.2 13.25 7.5 9.2 8.8 8 12.75 6.8 8.8 2.75 7.5 6.8 6.2 8 2.25Z',
};

export function Icon({ name, className = '', strokeWidth = 1.25 }) {
  return <svg className={`icon ${className}`} viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === 'panel' && <rect x="2" y="3" width="12" height="10" rx="1.5" />}
    {name === 'help' && <circle cx="8" cy="8" r="6" />}
    {name === 'copy' && <rect x="5.75" y="5.75" width="7.75" height="7.75" rx="1.5" />}
    {name === 'contrast' && <><circle cx="8" cy="8" r="5.5" /><path d="M8 2.5a5.5 5.5 0 0 1 0 11Z" fill="currentColor" /></>}
    {name === 'logo' && <>
      <rect x="2.25" y="2.25" width="4.75" height="4.25" rx="1" />
      <rect x="9" y="9.5" width="4.75" height="4.25" rx="1" />
      <path d="M7 4.375h3.5a1 1 0 0 1 1 1V9.5M4.625 6.5v4.125a1 1 0 0 0 1 1H9" />
    </>}
    {name === 'search' && <><circle cx="7.25" cy="7.25" r="4.5" /><path d="m10.75 10.75 2.75 2.75" /></>}
    {name === 'sidebarLeft' && <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M6.25 3v10" /></>}
    {name === 'sidebarRight' && <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M9.75 3v10" /></>}
    {name === 'mode' && <circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" />}
    {name === 'sliders' && <><circle cx="11" cy="4.25" r="1.25" /><circle cx="6" cy="8" r="1.25" /><circle cx="10" cy="11.75" r="1.25" /></>}
    {name === 'textSearch' && <><circle cx="11.25" cy="10.25" r="2" /><path d="m12.75 11.75 1.5 1.5" /></>}
    {name === 'network' && <><circle cx="8" cy="3.5" r="1.5" /><circle cx="3.5" cy="11.75" r="1.5" /><circle cx="12.5" cy="11.75" r="1.5" /></>}
    {paths[name] && <path d={paths[name]} />}
  </svg>;
}

// "Инспектор" button icon: a window with a right column and a bottom strip; the filled part is where the inspector is now.
export function InspectorIcon({ place }) {
  return <svg className="icon inspector-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <defs><clipPath id="inspector-clip"><rect x="2" y="3" width="12" height="10" rx="2" /></clipPath></defs>
    <g clipPath="url(#inspector-clip)" fill="currentColor" stroke="none">
      {place === 'right' && <rect x="10" y="3" width="4" height="10" />}
      {place === 'bottom' && <rect x="2" y="9.5" width="12" height="3.5" />}
    </g>
    <rect x="2" y="3" width="12" height="10" rx="2" />
    <path d={place === 'bottom' ? 'M10 3v6.5' : place === 'right' ? 'M2 9.5h8' : 'M10 3v10M2 9.5h8'} />
  </svg>;
}

export function Fragments({ parts }) {
  return parts.map(([tone, text], index) => <span className={tone ?? undefined} key={index}>{text}</span>);
}
