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
};

export function Icon({ name, className = '' }) {
  return <svg className={`icon ${className}`} viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {name === 'panel' && <rect x="2" y="3" width="12" height="10" rx="1.5" />}
    {name === 'help' && <circle cx="8" cy="8" r="6" />}
    {name === 'copy' && <rect x="5.75" y="5.75" width="7.75" height="7.75" rx="1.5" />}
    {name === 'contrast' && <><circle cx="8" cy="8" r="5.5" /><path d="M8 2.5a5.5 5.5 0 0 1 0 11Z" fill="currentColor" /></>}
    <path d={paths[name]} />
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
