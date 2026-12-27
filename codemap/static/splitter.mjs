// Draggable divider for a side panel. Mouse, touch and keyboard.
// Dragging past the minimum size folds the panel into a wide strip at the edge; the strip stays grabbable,
// and dragging it back (or clicking it) opens the panel again. Double click restores the default size,
// or with `doubleClickFolds` folds the panel and opens it back at its last size.

export function clampSize(value, minimum, maximum) {
  return Math.min(Math.max(minimum, maximum), Math.max(minimum, Math.round(value)));
}

// Below half of the minimum size the panel folds; between that and the minimum it stays at the minimum.
export function resolveSize(raw, minimum, maximum) {
  if (raw < minimum / 2) return { collapsed: true };
  return { collapsed: false, size: clampSize(raw, minimum, maximum) };
}

const CLICK_DISTANCE = 4;

export function mountSplitter(handle, {
  axis = 'x', sign = 1, minimum, maximum, current, fallback, strip = 14, apply, storageKey, label,
  onChange, onDragStart, onDragEnd, doubleClickFolds = false,
}) {
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const vertical = axis === 'y';
  const keys = vertical ? { less: 'ArrowUp', more: 'ArrowDown' } : { less: 'ArrowLeft', more: 'ArrowRight' };
  const collapsedKey = `${storageKey}-collapsed`;
  let size;
  let preferred;
  let collapsed = false;
  let low;
  let high;
  let drag;

  function read(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  function write(key, value) {
    try {
      if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
    } catch {
      // The choice lasts until the page is closed.
    }
  }

  const stored = Number(read(storageKey));
  if (Number.isFinite(stored) && stored > 0) preferred = stored;
  collapsed = read(collapsedKey) === '1';

  function limits() {
    low = minimum();
    high = Math.max(low, maximum());
    handle.setAttribute('aria-valuemin', 0);
    handle.setAttribute('aria-valuemax', high);
  }

  function show() {
    const visible = collapsed ? strip : size;
    // The second value is the width of the open panel, or the narrowest one it can open to while folded.
    apply(visible, collapsed ? low : size);
    handle.setAttribute('aria-valuenow', visible);
    handle.setAttribute('aria-valuetext', collapsed ? 'Панель свёрнута' : `${visible} пикс.`);
    handle.setAttribute('aria-label', collapsed ? `${label}: свёрнута, потяните или нажмите${doubleClickFolds ? ' дважды' : ''}, чтобы открыть` : label);
    if (collapsed) handle.dataset.collapsed = ''; else delete handle.dataset.collapsed;
  }

  function change(next) {
    const before = collapsed;
    collapsed = next;
    write(collapsedKey, next ? '1' : null);
    show();
    if (before !== next) onChange?.(next);
  }

  function open(value) {
    size = clampSize(value, low, high);
    change(false);
    show();
  }

  // The size before the gesture started is what the strip opens back to, not the minimum passed on the way.
  function fold() {
    if (!collapsed) {
      preferred = drag?.restore ?? size ?? preferred;
      if (preferred !== undefined) write(storageKey, preferred);
    }
    change(true);
  }

  function follow(raw) {
    const result = resolveSize(raw, low, high);
    if (result.collapsed) fold();
    else open(result.size);
  }

  function save() {
    if (!collapsed && size !== undefined) {
      preferred = size;
      write(storageKey, size);
    }
  }

  function fit() {
    limits();
    if (collapsed) { show(); return; }
    if (preferred !== undefined) open(preferred);
    else if (current() < low) { size = low; show(); }
  }

  function reset() {
    preferred = undefined;
    write(storageKey, null);
    apply(null);
    limits();
    size = clampSize(fallback(), low, high);
    change(false);
    apply(null);
    handle.setAttribute('aria-valuenow', current());
  }

  function finish() {
    if (!drag) return;
    drag = undefined;
    delete handle.dataset.resizing;
    onDragEnd?.();
  }

  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
  handle.tabIndex = 0;
  if (label) handle.setAttribute('aria-label', label);

  handle.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      toggle();
      return;
    }
    const step = event.shiftKey ? 64 : 16;
    const base = collapsed ? 0 : size;
    const next = {
      [keys.less]: base - sign * step, [keys.more]: base + sign * step, Home: 0, End: high,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    follow(next);
    save();
  }, options);

  handle.addEventListener('pointerdown', (event) => {
    if (drag || event.button !== 0) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    limits();
    if (size === undefined) size = clampSize(current(), low, high);
    drag = {
      id: event.pointerId, origin: vertical ? event.clientY : event.clientX,
      start: collapsed ? strip : size, restore: collapsed ? undefined : size, wasCollapsed: collapsed, moved: false,
    };
    onDragStart?.();
    handle.setPointerCapture(drag.id);
    handle.dataset.resizing = '';
  }, options);

  handle.addEventListener('pointermove', (event) => {
    if (event.pointerId !== drag?.id) return;
    const delta = (vertical ? event.clientY : event.clientX) - drag.origin;
    if (Math.abs(delta) >= CLICK_DISTANCE) drag.moved = true;
    if (drag.moved) follow(drag.start + sign * delta);
  }, options);

  handle.addEventListener('pointerup', (event) => {
    if (event.pointerId !== drag?.id) return;
    const { wasCollapsed, moved } = drag;
    // A plain click on the folded strip opens the panel at its last size. Not where a double click does it:
    // the strip would move away and the second click would land on the panel content.
    if (wasCollapsed && !moved && !doubleClickFolds) open(preferred ?? fallback());
    finish();
    save();
  }, options);

  handle.addEventListener('lostpointercapture', (event) => {
    if (event.pointerId === drag?.id) finish();
  }, options);

  function toggle() {
    if (collapsed) open(preferred ?? fallback()); else fold();
    save();
  }

  handle.addEventListener('dblclick', doubleClickFolds ? toggle : reset, options);
  window.addEventListener('resize', fit, options);
  limits();
  if (collapsed) {
    size = preferred;
    show();
    onChange?.(true);
  } else if (preferred !== undefined) {
    open(preferred);
  } else {
    handle.setAttribute('aria-valuenow', current());
  }

  return {
    isCollapsed: () => collapsed,
    // Opens a folded panel at its last size (used by buttons elsewhere that ask for the panel).
    expand() {
      if (!collapsed) return;
      limits();
      open(preferred ?? fallback());
      save();
    },
    // Folds the panel and hands the focus to its strip: the button that asked for it is hidden now.
    fold() {
      if (!collapsed) toggle();
      handle.focus({ preventScroll: true });
    },
    destroy() { finish(); listeners.abort(); },
  };
}
