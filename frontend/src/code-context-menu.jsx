import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './icons.jsx';

const DEF_OR_CLASS = /^([ \t]*)(?:async[ \t]+)?(class|def)[ \t]+([A-Za-z_]\w*)/;

export function detectPythonSymbol(sourceText, startLine, endLine) {
  if (!sourceText || !startLine) return '';
  const lines = String(sourceText).split('\n');
  const from = Math.max(1, startLine);
  const to = Math.min(lines.length, Math.max(from, endLine || from));

  // 1. Prefer a class or def declared directly inside the selected range.
  for (let lineNo = from; lineNo <= to; lineNo += 1) {
    const match = DEF_OR_CLASS.exec(lines[lineNo - 1] ?? '');
    if (match) {
      const [, indent, kind, name] = match;
      if (kind === 'def' && indent.length > 0) {
        const owner = findEnclosingClass(lines, lineNo - 1);
        return owner ? `${owner}.${name}` : name;
      }
      return name;
    }
  }

  // 2. Otherwise find the function, method or class whose body holds the first selected line.
  let at = from - 1;
  while (at > 0 && !lines[at]?.trim()) at -= 1; // an empty line belongs with the code above it
  const found = enclosing(lines, at);
  if (!found) return '';
  const [, , kind, name] = found.match;
  const owner = kind === 'def' ? findEnclosingClass(lines, found.index) : '';
  return owner ? `${owner}.${name}` : name;
}

const indentOf = (line) => line.length - line.trimStart().length;
const CLOSING = /^\s*[)\]}]/;

// The nearest def or class around a line. Any other line that stands further left ends a block, so a function above it is not around.
function enclosing(lines, index) {
  let indent = indentOf(lines[index] ?? '');
  // A closing bracket belongs to the line that opened it, and that line stands at the same place.
  if (CLOSING.test(lines[index] ?? '')) indent += 1;
  for (let at = index - 1; at >= 0 && indent > 0; at -= 1) {
    const line = lines[at];
    if (!line.trim() || line.trimStart().startsWith('#') || CLOSING.test(line) || indentOf(line) >= indent) continue;
    const match = DEF_OR_CLASS.exec(line);
    if (match) return { match, index: at };
    indent = indentOf(line);
  }
  return null;
}

function findEnclosingClass(lines, index) {
  const match = enclosing(lines, index)?.match;
  return match?.[2] === 'class' ? match[3] : '';
}

export function formatLineLocation(path, startLine, endLine) {
  if (!startLine) return path;
  const end = Math.max(startLine, endLine || startLine);
  return startLine === end ? `${path}:${startLine}` : `${path}:${startLine}–${end}`;
}

export function buildAskPrompt({ path, sourceText, startLine, endLine }) {
  const isPython = /\.py$/i.test(path ?? '');
  const symbol = isPython ? detectPythonSymbol(sourceText, startLine, endLine) : '';
  const location = formatLineLocation(path, startLine, endLine);
  const prompt = symbol
    ? `Объясни \`${symbol}\` (\`${location}\`)`
    : `Объясни \`${location}\``;
  return { symbol, location, prompt };
}

export function selectionLineRange(codeEl, sourceText, clientY) {
  const totalLines = Math.max(1, String(sourceText ?? '').split('\n').length);
  const selection = window.getSelection?.();
  if (selection && !selection.isCollapsed && selection.rangeCount > 0 && codeEl) {
    const range = selection.getRangeAt(0);
    if (codeEl.contains(range.commonAncestorContainer) || codeEl.contains(range.startContainer)) {
      const selectedText = selection.toString();
      if (selectedText.trim().length > 0) {
        const startProbe = document.createRange();
        startProbe.setStart(codeEl, 0);
        startProbe.setEnd(range.startContainer, range.startOffset);
        const startLine = Math.min(totalLines, startProbe.toString().split('\n').length);

        const endProbe = document.createRange();
        endProbe.setStart(codeEl, 0);
        endProbe.setEnd(range.endContainer, range.endOffset);
        const beforeEnd = endProbe.toString();
        let endLine = beforeEnd.split('\n').length;
        if (beforeEnd.endsWith('\n') && endLine > startLine) endLine -= 1;
        endLine = Math.max(startLine, Math.min(totalLines, endLine));
        return { startLine, endLine, selectedText };
      }
    }
  }

  // Fallback: compute line from right-click vertical position
  let line = 1;
  if (codeEl && typeof clientY === 'number') {
    const style = getComputedStyle(codeEl);
    const rect = codeEl.getBoundingClientRect();
    const padTop = parseFloat(style.paddingTop) || 0;
    const lineHeight = parseFloat(style.lineHeight) || 21;
    line = Math.floor((clientY - rect.top - padTop) / lineHeight) + 1;
    line = Math.max(1, Math.min(totalLines, line));
  }
  return { startLine: line, endLine: line, selectedText: '' };
}

export function CodeContextMenu({
  open,
  x,
  y,
  reference,
  hasSelection,
  githubUrl,
  onAsk,
  onCopy,
  onCopyLocation,
  onSelectAll,
  onClose,
}) {
  const menuRef = useRef(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    if (!open || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const pad = 8;
    const left = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
    const top = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad));
    setPos({ left, top });
  }, [open, x, y]);

  useEffect(() => {
    if (!open) return undefined;
    const first = menuRef.current?.querySelector('[role=menuitem]:not(:disabled)');
    first?.focus({ preventScroll: true });

    const onPointerDown = (event) => {
      if (!menuRef.current?.contains(event.target)) onClose();
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
        const items = Array.from(menuRef.current?.querySelectorAll('[role=menuitem]:not(:disabled)') ?? []);
        if (!items.length) return;
        event.preventDefault();
        const current = items.indexOf(document.activeElement);
        let next = 0;
        if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = items.length - 1;
        else if (event.key === 'ArrowDown') next = (current + 1 + items.length) % items.length;
        else next = (current - 1 + items.length) % items.length;
        items[next]?.focus();
      }
    };
    const onScrollOrResize = () => onClose();

    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('blur', onScrollOrResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('blur', onScrollOrResize);
    };
  }, [open, onClose]);

  if (!open) return null;

  const badgeText = reference
    ? (reference.symbol
      ? `${reference.symbol} · ${reference.startLine === reference.endLine ? reference.startLine : `${reference.startLine}–${reference.endLine}`}`
      : (reference.startLine === reference.endLine ? `стр. ${reference.startLine}` : `стр. ${reference.startLine}–${reference.endLine}`))
    : '';

  return (
    <div
      ref={menuRef}
      className="code-context-menu"
      role="menu"
      aria-label="Действия с кодом"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <button type="button" role="menuitem" className="code-ctx-item is-primary" onClick={() => { onAsk(); onClose(); }}>
        <Icon name="sparkles" className="code-ctx-icon" strokeWidth={1.5} />
        <span className="code-ctx-text">
          <span className="code-ctx-label">Спросить у нейросети</span>
          {badgeText && <span className="code-ctx-meta">{badgeText}</span>}
        </span>
      </button>
      <div className="code-ctx-sep" role="separator" />
      <button type="button" role="menuitem" className="code-ctx-item" disabled={!hasSelection}
        onClick={() => { onCopy(); onClose(); }}>
        <Icon name="copy" className="code-ctx-icon" strokeWidth={1.5} />
        <span className="code-ctx-label">Копировать</span>
        <kbd className="code-ctx-kbd">Ctrl+C</kbd>
      </button>
      <button type="button" role="menuitem" className="code-ctx-item"
        onClick={() => { onCopyLocation(); onClose(); }}>
        <Icon name="code" className="code-ctx-icon" strokeWidth={1.5} />
        <span className="code-ctx-label">Копировать ссылку на строки</span>
      </button>
      <button type="button" role="menuitem" className="code-ctx-item"
        onClick={() => { onSelectAll(); onClose(); }}>
        <Icon name="list" className="code-ctx-icon" strokeWidth={1.5} />
        <span className="code-ctx-label">Выделить всё</span>
        <kbd className="code-ctx-kbd">Ctrl+A</kbd>
      </button>
      {githubUrl && (
        <>
          <div className="code-ctx-sep" role="separator" />
          <a role="menuitem" className="code-ctx-item" href={githubUrl} target="_blank" rel="noopener noreferrer"
            onClick={onClose}>
            <Icon name="external" className="code-ctx-icon" strokeWidth={1.5} />
            <span className="code-ctx-label">Открыть на GitHub</span>
          </a>
        </>
      )}
    </div>
  );
}
