import { cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './icons.jsx';

// The tabs of both panels stand in the toolbar, while their state stays in the panel they switch.
export function TitlebarSlot({ id, children }) {
  const [slot, setSlot] = useState(null);
  useLayoutEffect(() => setSlot(document.getElementById(id)), [id]);
  return slot && createPortal(children, slot);
}

function portalTarget(el) {
  return el?.closest?.('.workspace') ?? document.querySelector('.workspace') ?? document.body;
}

function clampPosition(triggerRect, popRect, { placement = 'bottom', align = 'start', gap = 6 } = {}) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const pad = 8;

  let top = placement === 'top' ? triggerRect.top - popRect.height - gap : triggerRect.bottom + gap;
  if (placement === 'bottom' && top + popRect.height > vh - pad && triggerRect.top - popRect.height - gap >= pad) {
    top = triggerRect.top - popRect.height - gap;
  } else if (placement === 'top' && top < pad && triggerRect.bottom + popRect.height + gap <= vh - pad) {
    top = triggerRect.bottom + gap;
  }
  top = Math.max(pad, Math.min(vh - popRect.height - pad, top));

  let left = align === 'end'
    ? triggerRect.right - popRect.width
    : align === 'center'
      ? triggerRect.left + (triggerRect.width - popRect.width) / 2
      : triggerRect.left;
  left = Math.max(pad, Math.min(vw - popRect.width - pad, left));

  return { top: Math.round(top), left: Math.round(left) };
}

function useFloatingPosition(open, anchorRef, popRef, options) {
  const [pos, setPos] = useState(null);
  const { placement = 'bottom', align = 'start', gap = 6, matchWidth = false, minWidth = 0 } = options;

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) { setPos(null); return undefined; }

    const update = () => {
      const anchor = anchorRef.current;
      const pop = popRef.current;
      if (!anchor || !pop) return;
      const triggerRect = anchor.getBoundingClientRect();
      if (matchWidth) {
        pop.style.minWidth = `${Math.max(minWidth, Math.round(triggerRect.width))}px`;
      } else if (minWidth) {
        pop.style.minWidth = `${minWidth}px`;
      }
      const popRect = pop.getBoundingClientRect();
      setPos(clampPosition(triggerRect, popRect, { placement, align, gap }));
    };

    update();
    const raf = requestAnimationFrame(update);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, placement, align, gap, matchWidth, minWidth]);

  return pos;
}

export function Tooltip({ content, shortcut, side = 'bottom', delay = 380, disabled = false, children }) {
  const [open, setOpen] = useState(false);
  const timerRef = useRef(0);
  const triggerRef = useRef(null);
  const tipRef = useRef(null);
  const id = useId();

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = 0;
    }
  };

  useEffect(() => () => clearTimer(), []);
  useEffect(() => { if (disabled) { clearTimer(); setOpen(false); } }, [disabled]);

  const pos = useFloatingPosition(open && Boolean(content) && !disabled, triggerRef, tipRef, {
    placement: side,
    align: 'center',
    gap: 6,
  });

  if (!isValidElement(children) || !content) return children;

  const schedule = (ms) => {
    if (disabled) return;
    clearTimer();
    timerRef.current = setTimeout(() => { timerRef.current = 0; setOpen(true); }, ms);
  };
  const closeNow = () => { clearTimer(); setOpen(false); };

  const child = children;
  const merged = cloneElement(child, {
    ref: (node) => {
      triggerRef.current = node;
      const origRef = child.ref;
      if (typeof origRef === 'function') origRef(node);
      else if (origRef && typeof origRef === 'object') origRef.current = node;
    },
    'aria-describedby': open ? id : child.props['aria-describedby'],
    onPointerEnter: (event) => {
      child.props.onPointerEnter?.(event);
      if (event.pointerType !== 'touch') schedule(delay);
    },
    onPointerLeave: (event) => {
      child.props.onPointerLeave?.(event);
      closeNow();
    },
    onPointerDown: (event) => {
      child.props.onPointerDown?.(event);
      closeNow();
    },
    onFocus: (event) => {
      child.props.onFocus?.(event);
      if (event.currentTarget.matches?.(':focus-visible')) schedule(180);
    },
    onBlur: (event) => {
      child.props.onBlur?.(event);
      closeNow();
    },
    onKeyDown: (event) => {
      child.props.onKeyDown?.(event);
      if (event.key === 'Escape') closeNow();
    },
  });

  return (
    <>
      {merged}
      {open && !disabled && createPortal(
        <div
          id={id}
          ref={tipRef}
          role="tooltip"
          className="ui-tooltip"
          style={pos ? { top: `${pos.top}px`, left: `${pos.left}px`, visibility: 'visible' } : { top: 0, left: 0, visibility: 'hidden' }}
        >
          <span>{content}</span>
          {shortcut && <kbd className="ui-tooltip-kbd">{shortcut}</kbd>}
        </div>,
        portalTarget(triggerRef.current),
      )}
    </>
  );
}

export function DropdownMenu({ open, onOpenChange, trigger, align = 'end', placement = 'bottom', ariaLabel, className = '', minWidth = 220, children }) {
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const pos = useFloatingPosition(open, triggerRef, menuRef, { placement, align, gap: 6, minWidth });

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (menuRef.current?.contains(event.target) || triggerRef.current?.contains(event.target)) return;
      onOpenChange(false);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onOpenChange(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      const first = menuRef.current?.querySelector('[role^="menuitem"]:not(:disabled)');
      first?.focus({ preventScroll: true });
    });
  }, [open]);

  function handleMenuKeyDown(event) {
    const items = [...(menuRef.current?.querySelectorAll('[role^="menuitem"]:not(:disabled)') ?? [])];
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(index + 1) % items.length].focus({ preventScroll: true });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(index - 1 + items.length) % items.length].focus({ preventScroll: true });
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus({ preventScroll: true });
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus({ preventScroll: true });
    }
  }

  const triggerEl = isValidElement(trigger)
    ? cloneElement(trigger, {
      ref: (node) => {
        triggerRef.current = node;
        const origRef = trigger.ref;
        if (typeof origRef === 'function') origRef(node);
        else if (origRef && typeof origRef === 'object') origRef.current = node;
      },
      'aria-haspopup': 'menu',
      'aria-expanded': open,
      onClick: (event) => {
        trigger.props.onClick?.(event);
        onOpenChange(!open);
      },
    })
    : trigger;

  return (
    <>
      {triggerEl}
      {open && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={ariaLabel}
          className={`ui-menu ${className}`.trim()}
          onKeyDown={handleMenuKeyDown}
          style={pos ? { top: `${pos.top}px`, left: `${pos.left}px`, visibility: 'visible' } : { top: 0, left: 0, visibility: 'hidden' }}
        >
          {children}
        </div>,
        portalTarget(triggerRef.current),
      )}
    </>
  );
}

export function MenuSection({ title, children }) {
  return (
    <div className="ui-menu-section" role="group" aria-label={title}>
      {title && <div className="ui-menu-label">{title}</div>}
      {children}
    </div>
  );
}

export function MenuDivider() {
  return <div className="ui-menu-divider" role="separator" />;
}

export function MenuCheckboxItem({ checked, onSelect, label, description, icon, disabled = false }) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      disabled={disabled}
      className="ui-menu-item"
      onClick={() => { if (!disabled) onSelect(!checked); }}
    >
      {icon && <Icon name={icon} className="ui-menu-item-icon" strokeWidth={1.5} />}
      <span className="ui-menu-item-body">
        <span className="ui-menu-item-title">{label}</span>
        {description && <span className="ui-menu-item-desc">{description}</span>}
      </span>
      <span className="ui-menu-check-slot" aria-hidden="true">
        {checked && <Icon name="check" className="ui-menu-check" strokeWidth={1.6} />}
      </span>
    </button>
  );
}

export function MenuActionItem({ onSelect, label, description, icon, disabled = false, active = false }) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      className={`ui-menu-item${active ? ' is-active' : ''}`}
      onClick={() => { if (!disabled) onSelect(); }}
    >
      {icon && <Icon name={icon} className="ui-menu-item-icon" strokeWidth={1.5} />}
      <span className="ui-menu-item-body">
        <span className="ui-menu-item-title">{label}</span>
        {description && <span className="ui-menu-item-desc">{description}</span>}
      </span>
    </button>
  );
}

export function SelectMenu({ id, value, options, onChange, ariaLabel, placeholder = 'Выберите…', className = '', triggerClassName = '', align = 'start', minWidth = 220 }) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const triggerRef = useRef(null);
  const listRef = useRef(null);
  const listId = useId();
  const pos = useFloatingPosition(open, triggerRef, listRef, { placement: 'bottom', align, gap: 6, matchWidth: true, minWidth });

  const selected = options.find((item) => item.value === value) ?? null;

  useEffect(() => {
    if (!open) return undefined;
    const idx = Math.max(0, options.findIndex((item) => item.value === value));
    setActiveIndex(idx);
    const onPointerDown = (event) => {
      if (listRef.current?.contains(event.target) || triggerRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, value, options]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const el = listRef.current?.querySelector(`[data-option-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  function commit(index) {
    const option = options[index];
    if (!option || option.disabled) return;
    onChange(option.value);
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  function handleKeyDown(event) {
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % options.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((current) => (current - 1 + options.length) % options.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(options.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      commit(activeIndex);
    }
  }

  return (
    <div className={`ui-select ${className}`.trim()}>
      <button
        id={id}
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? `${listId}-opt-${activeIndex}` : undefined}
        className={`ui-select-trigger ${triggerClassName}`.trim()}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={handleKeyDown}
      >
        {selected?.icon && <Icon name={selected.icon} className="ui-select-trigger-icon" strokeWidth={1.5} />}
        <span className="ui-select-trigger-label">{selected ? selected.label : placeholder}</span>
        <Icon name="chevronDown" className={`ui-select-chevron${open ? ' is-open' : ''}`} strokeWidth={1.5} />
      </button>
      {open && createPortal(
        <div
          id={listId}
          ref={listRef}
          role="listbox"
          aria-label={ariaLabel}
          className="ui-menu ui-select-list"
          style={pos ? { top: `${pos.top}px`, left: `${pos.left}px`, visibility: 'visible' } : { top: 0, left: 0, visibility: 'hidden' }}
        >
          {options.map((option, index) => {
            const isSelected = option.value === value;
            const isActive = index === activeIndex;
            return (
              <div
                key={option.value}
                id={`${listId}-opt-${index}`}
                data-option-index={index}
                role="option"
                aria-selected={isSelected}
                aria-disabled={option.disabled || undefined}
                className={`ui-menu-item ui-select-option${isActive ? ' is-highlighted' : ''}${isSelected ? ' is-selected' : ''}`}
                onPointerEnter={() => setActiveIndex(index)}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => commit(index)}
              >
                {option.icon && <Icon name={option.icon} className="ui-menu-item-icon" strokeWidth={1.5} />}
                <span className="ui-menu-item-body">
                  <span className="ui-menu-item-title">{option.label}</span>
                  {option.description && <span className="ui-menu-item-desc">{option.description}</span>}
                </span>
                <span className="ui-menu-check-slot" aria-hidden="true">
                  {isSelected && <Icon name="check" className="ui-menu-check" strokeWidth={1.6} />}
                </span>
              </div>
            );
          })}
        </div>,
        portalTarget(triggerRef.current),
      )}
    </div>
  );
}

function fuzzyScore(text, needle) {
  const lower = text.toLowerCase();
  const exact = lower.indexOf(needle);
  if (exact !== -1) {
    const startBonus = exact === 0 ? 120 : 80 - Math.min(40, exact);
    return { score: startBonus, indices: Array.from({ length: needle.length }, (_, i) => exact + i) };
  }
  const indices = [];
  let cursor = 0;
  for (let i = 0; i < lower.length && cursor < needle.length; i += 1) {
    if (lower[i] === needle[cursor]) {
      indices.push(i);
      cursor += 1;
    }
  }
  if (cursor < needle.length) return null;
  let spread = 0;
  for (let i = 1; i < indices.length; i += 1) spread += indices[i] - indices[i - 1] - 1;
  return { score: Math.max(10, 55 - spread * 2), indices };
}

function HighlightText({ text, needle }) {
  if (!needle) return text;
  const match = fuzzyScore(text, needle);
  if (!match?.indices?.length) return text;
  const set = new Set(match.indices);
  const parts = [];
  let buf = '';
  let marked = false;
  for (let i = 0; i < text.length; i += 1) {
    const isHit = set.has(i);
    if (i > 0 && isHit !== marked) {
      parts.push(marked ? <mark key={i} className="ui-match">{buf}</mark> : buf);
      buf = '';
    }
    marked = isHit;
    buf += text[i];
  }
  if (buf) parts.push(marked ? <mark key="end" className="ui-match">{buf}</mark> : buf);
  return parts;
}

export function ModuleCombobox({ groups = [], selectedPath = '', onSelect, onOpenCode, onFilterChange, placeholder = 'Найти модуль…' }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef(null);
  const wrapRef = useRef(null);
  const listRef = useRef(null);
  const listId = useId();
  const pos = useFloatingPosition(open, wrapRef, listRef, { placement: 'bottom', align: 'start', gap: 6, minWidth: 320 });

  const needle = query.trim().toLowerCase();

  const { filteredGroups, flatItems } = useMemo(() => {
    const scoredGroups = [];
    for (const group of groups) {
      const matched = [];
      let bestGroupScore = -1;
      for (const item of group.items) {
        if (!needle) {
          matched.push({ item, score: 0 });
          continue;
        }
        const nameMatch = fuzzyScore(item.name, needle);
        const exactName = item.name.toLowerCase().includes(needle);
        const exactPath = item.path.toLowerCase().includes(needle);
        const exactSub = item.subtitle ? item.subtitle.toLowerCase().includes(needle) : false;
        const exactCat = group.title.toLowerCase().includes(needle);
        const score = exactName
          ? 200 + (nameMatch?.score ?? 0)
          : nameMatch
            ? 100 + nameMatch.score
            : exactPath
              ? 60
              : exactSub
                ? 40
                : exactCat
                  ? 20
                  : -1;
        if (score >= 0) {
          matched.push({ item, score });
          if (score > bestGroupScore) bestGroupScore = score;
        }
      }
      if (!matched.length) continue;
      if (needle) matched.sort((a, b) => b.score - a.score || (a.item.path < b.item.path ? -1 : 1));
      scoredGroups.push({ key: group.key, title: group.title, bestScore: bestGroupScore, matched });
    }
    if (needle) scoredGroups.sort((a, b) => b.bestScore - a.bestScore);
    const resultGroups = [];
    const flat = [];
    for (const group of scoredGroups) {
      const entries = group.matched.map((entry) => {
        const idx = flat.length;
        flat.push(entry.item);
        return { ...entry.item, flatIndex: idx };
      });
      resultGroups.push({ key: group.key, title: group.title, items: entries });
    }
    return { filteredGroups: resultGroups, flatItems: flat };
  }, [groups, needle]);

  useEffect(() => {
    setActiveIndex((prev) => {
      if (!flatItems.length) return -1;
      if (needle) return 0;
      const selIdx = flatItems.findIndex((item) => item.path === selectedPath);
      return selIdx >= 0 ? selIdx : Math.min(Math.max(0, prev), flatItems.length - 1);
    });
  }, [flatItems, needle, selectedPath, open]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (wrapRef.current?.contains(event.target) || listRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    listRef.current?.querySelector(`[data-combo-index="${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  function handleChange(next) {
    setQuery(next);
    setOpen(true);
    onFilterChange?.(next);
  }

  function clear() {
    setQuery('');
    onFilterChange?.('');
    setOpen(true);
    inputRef.current?.focus({ preventScroll: true });
  }

  function choose(item, openCode = false) {
    if (!item) return;
    setOpen(false);
    setQuery('');
    onFilterChange?.('');
    if (openCode) onOpenCode?.(item.path);
    else onSelect?.(item.path);
    inputRef.current?.blur();
  }

  function handleKeyDown(event) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) setOpen(true);
      else if (flatItems.length) setActiveIndex((current) => (current + 1) % flatItems.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) setOpen(true);
      else if (flatItems.length) setActiveIndex((current) => (current - 1 + flatItems.length) % flatItems.length);
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      if (!open || activeIndex < 0 || !flatItems[activeIndex]) return;
      event.preventDefault();
      choose(flatItems[activeIndex], event.shiftKey);
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      if (query) {
        setQuery('');
        onFilterChange?.('');
      } else {
        setOpen(false);
        inputRef.current?.blur();
      }
    }
  }

  return (
    <div ref={wrapRef} className={`graph-search-field ui-combobox${open ? ' is-open' : ''}`}>
      <Icon name="search" className="graph-search-icon" strokeWidth={1.5} />
      <label className="sr-only" htmlFor="graph-query">Найти или выбрать модуль</label>
      <input
        ref={inputRef}
        id="graph-query"
        name="graph-query"
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? `${listId}-item-${activeIndex}` : undefined}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        value={query}
        onFocus={() => setOpen(true)}
        onChange={(event) => handleChange(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      {query && (
        <button
          className="graph-search-clear"
          type="button"
          aria-label="Очистить поиск"
          onPointerDown={(event) => event.preventDefault()}
          onClick={clear}
        >
          <Icon name="close" strokeWidth={1.5} />
        </button>
      )}
      {open && createPortal(
        <div
          id={listId}
          ref={listRef}
          role="listbox"
          aria-label="Модули репозитория"
          className="ui-menu ui-combobox-list"
          style={pos ? { top: `${pos.top}px`, left: `${pos.left}px`, visibility: 'visible' } : { top: 0, left: 0, visibility: 'hidden' }}
        >
          {filteredGroups.length === 0 ? (
            <div className="ui-combobox-empty">
              <p>Модули не найдены</p>
              <span>Попробуйте другое имя файла или часть пути</span>
            </div>
          ) : (
            filteredGroups.map((group) => (
              <div key={group.key} className="ui-menu-section" role="group" aria-label={group.title}>
                <div className="ui-menu-label">{group.title}</div>
                {group.items.map((item) => {
                  const isActive = item.flatIndex === activeIndex;
                  const isSelected = item.path === selectedPath;
                  return (
                    <div
                      key={item.path}
                      id={`${listId}-item-${item.flatIndex}`}
                      data-combo-index={item.flatIndex}
                      role="option"
                      aria-selected={isSelected}
                      className={`ui-menu-item ui-combobox-item${isActive ? ' is-highlighted' : ''}${isSelected ? ' is-selected' : ''}`}
                      onPointerEnter={() => setActiveIndex(item.flatIndex)}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => choose(item, false)}
                    >
                      <i className={`ui-combo-dot role-dot role-${item.role}`} aria-hidden="true" />
                      <span className="ui-menu-item-body">
                        <span className="ui-combo-title">
                          <span className="ui-combo-name"><HighlightText text={item.name} needle={needle} /></span>
                          {item.number > 0 && <span className="ui-combo-num" title="Порядок чтения">{item.number}</span>}
                        </span>
                        <span className="ui-combo-path">
                          {item.folder ? <HighlightText text={item.folder} needle={needle} /> : 'корень проекта'}
                        </span>
                      </span>
                      <span className="ui-combo-actions">
                        {isSelected && <Icon name="check" className="ui-menu-check" strokeWidth={1.6} />}
                        <Tooltip content="Открыть исходник" shortcut="Shift+Enter" side="left">
                          <button
                            type="button"
                            className="ui-combo-open"
                            aria-label={`Открыть код ${item.path}`}
                            onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
                            onClick={(event) => { event.stopPropagation(); choose(item, true); }}
                          >
                            <Icon name="code" strokeWidth={1.5} />
                          </button>
                        </Tooltip>
                      </span>
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>,
        portalTarget(wrapRef.current),
      )}
    </div>
  );
}
