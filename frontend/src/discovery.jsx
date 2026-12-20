/*!
 * React, React DOM, and Scheduler
 * MIT License
 *
 * Copyright (c) Meta Platforms, Inc. and affiliates.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { createContext, memo, useContext, useMemo, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { highlightPython } from '../../codemap/static/edge-code.mjs';
import { Fragments, Icon } from './icons.jsx';
import { followLink } from './api.js';
import { ActivityStepsList, formatDuration } from './activity-log.jsx';
import { Tooltip } from './ui.jsx';

const answerRemarkPlugins = [remarkGfm];
const answerContext = createContext(null);
const PYTHON_LANGS = new Set(['python', 'py', 'py3', 'python3']);
const CODE_COLLAPSE_THRESHOLD = 12;
const CODE_PREVIEW_LINES = 10;

function normalizeHeadingCompare(value) {
  return String(value ?? '')
    .replace(/[`*_~[\]()]/g, ' ')
    .replace(/[^\p{L}\p{N}_]+/gu, ' ')
    .trim()
    .toLowerCase();
}

export function stripRedundantHeading(text, question) {
  if (!text || !question) return text ?? '';
  const source = String(text);
  const match = source.match(/^[ \t]*#{1,6}[ \t]+([^\r\n]+)(?:\r?\n|$)/);
  if (!match) return source;
  const headingNorm = normalizeHeadingCompare(match[1]);
  const questionNorm = normalizeHeadingCompare(question);
  if (!headingNorm || !questionNorm) return source;

  let redundant = headingNorm === questionNorm
    || headingNorm.includes(questionNorm)
    || questionNorm.includes(headingNorm);

  if (!redundant) {
    const hWords = new Set(headingNorm.split(' ').filter((w) => w.length >= 2));
    const qWords = new Set(questionNorm.split(' ').filter((w) => w.length >= 2));
    if (hWords.size && qWords.size) {
      let overlap = 0;
      for (const word of hWords) {
        if (qWords.has(word)) overlap += 1;
      }
      const ratio = overlap / Math.min(hWords.size, qWords.size);
      if (ratio >= 0.75) redundant = true;
    }
  }
  if (!redundant) return source;
  return source.slice(match[0].length).replace(/^(?:\r?\n)+/, '');
}

export function highlightPythonLine(line) {
  const parts = highlightPython(line);
  if (!parts.length) return parts;
  let prevSignificant = null;
  return parts.map((part, index) => {
    let kind = part.kind;
    if (!kind && /^[A-Za-z_]\w*$/.test(part.text)) {
      const next = parts[index + 1]?.text ?? '';
      if (prevSignificant?.kind === 'keyword' && (prevSignificant.text === 'def' || prevSignificant.text === 'class')) {
        kind = 'function';
      } else if (next.startsWith('(')) {
        kind = 'function';
      }
    }
    if (part.text.trim()) prevSignificant = { text: part.text, kind };
    return kind === part.kind ? part : { text: part.text, kind };
  });
}

function safeAnswerUrl(href) {
  if (!href) return null;
  try {
    const url = new URL(href);
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function AnswerLink({ href, title, children }) {
  const safe = safeAnswerUrl(href);
  if (!safe) return <span>{children}</span>;
  return <a href={safe} title={title} target="_blank" rel="noopener noreferrer">{children}</a>;
}

function AnswerCodeBlock({ language, code }) {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const normalizedLang = (language ?? '').toLowerCase();
  const isPython = PYTHON_LANGS.has(normalizedLang);
  const raw = String(code ?? '').replace(/\n$/, '');
  const lines = raw.split('\n');
  const collapsible = lines.length > CODE_COLLAPSE_THRESHOLD;
  const visibleLines = collapsible && !expanded ? lines.slice(0, CODE_PREVIEW_LINES) : lines;
  const hiddenCount = lines.length - CODE_PREVIEW_LINES;

  async function copyCode() {
    try {
      await navigator.clipboard?.writeText(raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className={`answer-code-wrap${collapsible && !expanded ? ' is-collapsed' : ''}`}>
      <div className="answer-code-head">
        <span className="answer-code-lang">{normalizedLang || 'код'}</span>
        <div className="answer-code-actions">
          <button type="button" className={`answer-code-btn${wrapped ? ' is-active' : ''}`}
            aria-pressed={wrapped} onClick={() => setWrapped((value) => !value)}>
            <span>Перенос</span>
          </button>
          <button type="button" className="answer-code-btn answer-code-copy" onClick={copyCode} aria-label="Скопировать код">
            <Icon name={copied ? 'check' : 'copy'} className="answer-code-copy-icon" strokeWidth={1.5} />
            <span>{copied ? 'Скопировано' : 'Копировать'}</span>
          </button>
        </div>
      </div>
      <pre className={`answer-code-block${wrapped ? ' is-wrapped' : ''}`} tabIndex={0}>
        <code>
          {visibleLines.map((line, lineIdx) => (
            <span className="answer-code-line" key={lineIdx}>
              {isPython
                ? highlightPythonLine(line).map((part, partIdx) => (
                  part.kind
                    ? <span key={partIdx} className={`syntax-${part.kind}`}>{part.text}</span>
                    : part.text
                ))
                : line}
              {lineIdx < visibleLines.length - 1 ? '\n' : ''}
            </span>
          ))}
        </code>
      </pre>
      {collapsible && (
        <button type="button" className="answer-code-expand" aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}>
          {expanded ? 'Свернуть код' : `Развернуть код (ещё ${hiddenCount})`}
        </button>
      )}
    </div>
  );
}

function AnswerPre({ children }) {
  const child = Array.isArray(children) ? children[0] : children;
  const className = child?.props?.className ?? '';
  const langMatch = /language-([\w-]+)/.exec(className);
  const raw = child?.props?.children;
  const text = Array.isArray(raw) ? raw.join('') : String(raw ?? '');
  return <AnswerCodeBlock language={langMatch?.[1] ?? ''} code={text} />;
}

function AnswerInlineCode({ children, className }) {
  const ctx = useContext(answerContext);
  if (className) return <code className={className}>{children}</code>;
  const raw = Array.isArray(children) ? children.join('') : String(children ?? '');
  const trimmed = raw.trim();

  let matched = null;
  let displayText = raw;
  let titleAttr;

  if (ctx && trimmed && !trimmed.includes(' ') && !trimmed.includes('\n')) {
    const byExact = ctx.sourceByPath.get(trimmed);
    const slash = trimmed.lastIndexOf('/');
    const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
    const isFilePath = slash >= 0 && /\.[A-Za-z0-9]{1,8}$/.test(base);

    if (byExact) {
      matched = byExact;
      if (isFilePath && !ctx.duplicateBasenames.has(base)) {
        displayText = base;
        titleAttr = trimmed;
      }
    } else if (!ctx.duplicateBasenames.has(trimmed) && ctx.sourceByBasename.has(trimmed)) {
      matched = ctx.sourceByBasename.get(trimmed);
      titleAttr = matched.source.path;
    } else if (isFilePath && !ctx.duplicateBasenames.has(base)) {
      displayText = base;
      titleAttr = trimmed;
    }
  }

  if (!matched) {
    return <code className="inline-symbol" title={titleAttr}>{displayText}</code>;
  }

  const range = formatRange(matched.source);
  return (
    <span className="inline-symbol-cited">
      <code className="inline-symbol" title={titleAttr ?? matched.source.path}>{displayText}</code>
      {ctx.openSource ? (
        <a className="inline-cite" href={matched.source.file_url}
          title={`${matched.source.path}, строки ${range}`}
          aria-label={`Источник ${matched.index + 1}: ${matched.source.path}, строки ${range}`}
          onClick={(event) => followLink(event, ctx.openSource)}>
          [{matched.index + 1}]
        </a>
      ) : (
        <span className="inline-cite" title={`${matched.source.path}, строки ${range}`}>[{matched.index + 1}]</span>
      )}
    </span>
  );
}

function AnswerTable({ children }) {
  return <div className="markdown-table" tabIndex={0} role="region" aria-label="Таблица"><table>{children}</table></div>;
}

const answerMarkdownComponents = {
  a: AnswerLink,
  img: ({ alt }) => alt || null,
  pre: AnswerPre,
  code: AnswerInlineCode,
  table: AnswerTable,
};

const AnswerMarkdown = memo(function AnswerMarkdown({ text }) {
  return (
    <Markdown remarkPlugins={answerRemarkPlugins} components={answerMarkdownComponents} skipHtml>
      {text}
    </Markdown>
  );
});

function InlineCode({ text }) {
  return text.split(/`([^`\n]+)`/).map((fragment, index) => (
    index % 2 === 0 ? fragment : <code key={index}>{fragment}</code>
  ));
}

export function parseAnswerBlocks(text) {
  if (!text) return [];
  const blocks = [];
  for (const chunk of String(text).split(/\n\s*\n+/)) {
    const lines = chunk.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim().length > 0);
    if (!lines.length) continue;

    let prose = [];
    let list = null;
    const flushProse = () => {
      if (!prose.length) return;
      blocks.push({ type: 'paragraph', text: prose.join('\n') });
      prose = [];
    };
    const flushList = () => {
      if (!list) return;
      blocks.push(list);
      list = null;
    };

    for (const line of lines) {
      const orderedMatch = line.match(/^(\d+)\.\s+(.*)$/);
      const bulletMatch = line.match(/^[-•]\s+(.*)$/);
      if (orderedMatch) {
        flushProse();
        if (!list || list.type !== 'ordered') {
          flushList();
          list = { type: 'ordered', items: [] };
        }
        list.items.push({ number: orderedMatch[1], text: orderedMatch[2] });
      } else if (bulletMatch) {
        flushProse();
        if (!list || list.type !== 'unordered') {
          flushList();
          list = { type: 'unordered', items: [] };
        }
        list.items.push({ text: bulletMatch[1] });
      } else {
        flushList();
        prose.push(line);
      }
    }
    flushProse();
    flushList();
  }
  return blocks;
}

function isSourceActive(source, selected) {
  return Boolean(
    selected &&
    selected.path === source.path &&
    selected.range?.[0] === source.start_line &&
    selected.range?.[1] === source.end_line
  );
}

function SourceItem({ source, openSource, children, heading = false, description, active = false }) {
  const lines = source.start_line === source.end_line
    ? String(source.start_line)
    : `${source.start_line}–${source.end_line}`;

  const slash = source.path.lastIndexOf('/');
  const folder = source.path.slice(0, slash + 1);
  const fileName = source.path.slice(slash + 1);

  return (
    <li className="question-source" data-active={active ? 'true' : undefined}>
      <a className="command question-file-link" href={source.file_url}
        aria-current={active ? 'location' : undefined}
        onClick={(event) => followLink(event, openSource)}>
        <Icon name="file" />
        {heading
          ? <h3 className="search-result-title">{source.path}</h3>
          : <span className="question-source-label">
              <code className="question-source-path"><span className="question-source-file">{fileName}</span>{folder && <span className="question-source-folder">{folder}</span>}</code>
            </span>}
        <code className="question-source-lines">{lines}</code>
      </a>
      {description ? <p className="guide-description">{description}</p> : null}
      <a className="command github-link question-github-link" href={source.github_url}
         target="_blank" rel="noopener noreferrer" aria-label={`Открыть на GitHub ${source.path}, строки ${lines}`}>
        <span className="github-label">GitHub</span><Icon name="external" />
      </a>
      {children}
    </li>
  );
}

export function groupSourcesByFile(sources) {
  const map = new Map();
  for (const source of sources ?? []) {
    let group = map.get(source.path);
    if (!group) {
      const slash = source.path.lastIndexOf('/');
      group = {
        path: source.path,
        folder: slash >= 0 ? source.path.slice(0, slash + 1) : '',
        fileName: source.path.slice(slash + 1),
        ranges: [],
      };
      map.set(source.path, group);
    }
    group.ranges.push(source);
  }
  return Array.from(map.values());
}

function formatRange(source) {
  return source.start_line === source.end_line
    ? String(source.start_line)
    : `${source.start_line}–${source.end_line}`;
}

function CompactSourceRow({ group, openSource, selected, duplicateName = false, focusable = true }) {
  const first = group.ranges[0];
  const single = group.ranges.length === 1;
  const singleActive = single && isSourceActive(first, selected);
  const tabIndex = focusable ? undefined : -1;

  return (
    <li className={`question-source question-source-row${single ? '' : ' question-source-group'}`}
      data-active={singleActive ? 'true' : undefined}>
      <a className="command question-file-link question-row-file" href={first.file_url}
        title={group.path}
        tabIndex={tabIndex}
        aria-current={singleActive ? 'location' : undefined}
        onClick={(event) => followLink(event, openSource)}>
        <Icon name="file" />
        <span className="question-source-label">
          <code className="question-source-path">
            <span className="question-source-file">{group.fileName}</span>
            {group.folder && (
              <span className={`question-source-folder${duplicateName ? ' is-required' : ''}`}>{group.folder}</span>
            )}
          </code>
        </span>
      </a>
      <div className="question-row-ranges" role="group" aria-label={`Строки в ${group.path}`}>
        {group.ranges.map((source) => {
          const lines = formatRange(source);
          const active = !single && isSourceActive(source, selected);
          return (
            <span className="question-range-chip" key={source.file_url} data-active={active ? 'true' : undefined}>
              <a className="question-range-link" href={source.file_url}
                tabIndex={tabIndex}
                aria-current={active ? 'location' : undefined}
                onClick={(event) => followLink(event, openSource)}>
                <code>{lines}</code>
              </a>
              <a className="question-range-gh" href={source.github_url}
                tabIndex={tabIndex}
                target="_blank" rel="noopener noreferrer"
                aria-label={`Открыть на GitHub ${source.path}, строки ${lines}`}>
                <Icon name="external" strokeWidth={1.5} />
              </a>
            </span>
          );
        })}
      </div>
    </li>
  );
}

function AnswerState({ status, errorMessage, question, onRetry, onOpenModelSettings }) {
  if (status === 'no_matches') {
    return (
      <p className="question-empty-inline" role="status">
        <span className="question-empty-lead">Нет совпадений в коде.</span>{' '}
        <span className="question-empty-hint">Попробуйте уточнить имя функции, класса или файла.</span>
      </p>
    );
  }
  if (status === 'unverified') {
    return (
      <p className="question-empty-inline" role="status">
        <span className="question-empty-lead">Не удалось подтвердить ответ источниками.</span>{' '}
        <span className="question-empty-hint">Спросите про конкретный файл или символ.</span>
      </p>
    );
  }
  if (status === 'model_unavailable' || status === 'error') {
    return (
      <div className="question-state is-error" role="alert">
        <p className="question-state-title">{status === 'model_unavailable' ? 'Модель недоступна' : 'Не удалось получить ответ'}</p>
        {errorMessage && <p className="question-state-note">{errorMessage}</p>}
        {(onRetry || onOpenModelSettings) && (
          <div className="question-state-actions">
            {onRetry && (
              <button type="button" className="question-state-btn" onClick={() => onRetry(question)}>
                Повторить
              </button>
            )}
            {onOpenModelSettings && (
              <button type="button" className="question-state-btn is-secondary" onClick={onOpenModelSettings}>
                Настройки моделей
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
  return <div className="question-answer"><p>Недостаточно данных</p></div>;
}

function AnswerContent({ text, question = '', sources = [], openSource = null, status = null, errorMessage = '', onRetry = null, onOpenModelSettings = null }) {
  const contextValue = useMemo(() => {
    const sourceByPath = new Map();
    const sourceByBasename = new Map();
    const baseToPaths = new Map();
    sources.forEach((source, index) => {
      if (!sourceByPath.has(source.path)) sourceByPath.set(source.path, { source, index });
      const slash = source.path.lastIndexOf('/');
      const base = slash >= 0 ? source.path.slice(slash + 1) : source.path;
      if (!baseToPaths.has(base)) baseToPaths.set(base, new Set());
      baseToPaths.get(base).add(source.path);
      if (!sourceByBasename.has(base)) sourceByBasename.set(base, { source, index });
    });
    const duplicateBasenames = new Set(
      Array.from(baseToPaths.entries()).filter(([, paths]) => paths.size > 1).map(([base]) => base),
    );
    return { sources, openSource, sourceByPath, sourceByBasename, duplicateBasenames };
  }, [sources, openSource]);

  if (status === 'no_matches' || status === 'unverified' || status === 'model_unavailable' || status === 'error') {
    return (
      <AnswerState status={status} errorMessage={errorMessage} question={question}
        onRetry={onRetry} onOpenModelSettings={onOpenModelSettings} />
    );
  }
  if (!text) {
    return <AnswerState status={null} errorMessage="" />;
  }
  const cleanedText = stripRedundantHeading(text, question);
  return (
    <answerContext.Provider value={contextValue}>
      <div className="question-answer answer-markdown">
        <AnswerMarkdown text={cleanedText} />
      </div>
    </answerContext.Provider>
  );
}

export function pluralFiles(count) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} файл`;
  if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) return `${count} файла`;
  return `${count} файлов`;
}

function Entry({
  title, text, sources, openSource, selected,
  status = null, trace = null, errorMessage = '', defaultExpanded = false, fresh = false,
  onRetry = null, onOpenModelSettings = null,
}) {
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(Boolean(defaultExpanded));

  const grouped = useMemo(() => groupSourcesByFile(sources), [sources]);
  const duplicateBasenames = useMemo(() => {
    const counts = new Map();
    for (const group of grouped) counts.set(group.fileName, (counts.get(group.fileName) ?? 0) + 1);
    return new Set(Array.from(counts.entries()).filter(([, count]) => count > 1).map(([name]) => name));
  }, [grouped]);

  const hasSources = sources.length > 0;
  const hasTrace = Boolean(trace?.steps?.length);

  return (
    <article className={`question-entry${fresh ? ' is-fresh' : ''}`}>
      <div className="question-user-row">
        <div className="question-user-bubble">{title}</div>
      </div>
      <div className="question-assistant-body">
        <AnswerContent text={text} question={title} sources={sources} openSource={openSource}
          status={status} errorMessage={errorMessage} onRetry={onRetry} onOpenModelSettings={onOpenModelSettings} />
        {(hasSources || hasTrace) && (
          <div className="question-footer">
            <div className="question-meta-bar">
              {hasSources && (
                <button type="button" className={`question-meta-toggle${sourcesOpen ? ' is-open' : ''}`}
                  aria-expanded={sourcesOpen} onClick={() => setSourcesOpen((value) => !value)}>
                  <span className="question-sources-head"><span>Источники</span><span className="sources-count">{pluralFiles(grouped.length)}</span></span>
                  <Icon name="chevron" className="question-meta-chevron" strokeWidth={1.5} />
                </button>
              )}
              {hasTrace && (
                <button type="button" className={`question-meta-toggle${logOpen ? ' is-open' : ''}`}
                  aria-expanded={logOpen} onClick={() => setLogOpen((value) => !value)}>
                  <span>Ход работы</span>
                  <span className="question-meta-sep" aria-hidden="true">·</span>
                  <span className="question-meta-duration">{formatDuration(trace.duration_ms)}</span>
                  <Icon name="chevron" className="question-meta-chevron" strokeWidth={1.5} />
                </button>
              )}
            </div>
            {hasSources && (
              <div className={`question-drawer${sourcesOpen ? ' is-open' : ''}`} aria-hidden={!sourcesOpen}>
                <div className="question-drawer-inner">
                  <ul className="question-sources" aria-label="Источники" role="list">
                    {grouped.map((group) => (
                      <CompactSourceRow key={group.path} group={group} openSource={openSource}
                        selected={selected} duplicateName={duplicateBasenames.has(group.fileName)}
                        focusable={sourcesOpen} />
                    ))}
                  </ul>
                </div>
              </div>
            )}
            {hasTrace && (
              <div className={`question-drawer${logOpen ? ' is-open' : ''}`} aria-hidden={!logOpen}>
                <div className="question-drawer-inner">
                  <ActivityStepsList steps={trace.steps} running={false} openSource={openSource} focusable={logOpen} />
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

export function HistoryEntries({ entries, openSource, selected, onRetry = null, onOpenModelSettings = null }) {
  return entries.map(({ id, question, answer, sources, status, trace, errorMessage, defaultExpanded, fresh }, index) => (
    <Entry key={id ?? `new-${index}`} title={question} text={answer} sources={sources ?? []}
      status={status ?? null} trace={trace ?? null} errorMessage={errorMessage ?? ''}
      defaultExpanded={Boolean(defaultExpanded)} fresh={Boolean(fresh)} openSource={openSource} selected={selected}
      onRetry={onRetry} onOpenModelSettings={onOpenModelSettings} />
  ));
}

export function MapEntries({ groups, openSource, graphDemo = false, roles = null }) {
  if (!graphDemo) {
    return groups.map(({ name, description, sources }, index) => (
      <Entry key={`${name}-${index}`} title={name} text={description} sources={sources} openSource={openSource} />
    ));
  }
  return groups.map(({ name, description, sources }, index) => (
    <CollapsibleMapSection key={`${name}-${index}`} title={name} count={sources.length} description={description} defaultOpen={index < 3}>
      <ul className="map-rows" role="list">
        {sources.map((source) => (
          <MapRow key={source.file_url} source={source} openSource={openSource} roles={roles} prefix={commonFolderPrefix(sources.map((item) => item.path))} />
        ))}
      </ul>
    </CollapsibleMapSection>
  ));
}

export function SearchResults({ hits, openSource, graphDemo = false, roles = null }) {
  if (!graphDemo) {
    return hits.map((hit) => (
      <SourceItem key={hit.file_url} source={hit} openSource={openSource} heading>
        <pre className="search-preview"><code><Fragments parts={hit.fragments} /></code></pre>
      </SourceItem>
    ));
  }
  return hits.map((hit) => {
    const lines = hit.start_line === hit.end_line ? String(hit.start_line) : `${hit.start_line}–${hit.end_line}`;
    const slash = hit.path.lastIndexOf('/');
    const folder = slash >= 0 ? hit.path.slice(0, slash) : '';
    const fileName = hit.path.slice(slash + 1);
    const role = roles?.get?.(hit.path);
    return (
      <li className="search-result-card" key={hit.file_url}>
        <div className="search-result-head">
          <a className="search-result-link" href={hit.file_url} onClick={(event) => followLink(event, openSource)}>
            {role ? <i className={`map-role-dot role-dot role-${role}`} aria-hidden="true" /> : <Icon name="file" className="search-result-icon" strokeWidth={1.5} />}
            <span className="search-result-meta">
              <span className="search-result-file">{fileName}</span>
              {folder && <span className="search-result-folder">{folder}</span>}
            </span>
            <code className="search-result-lines">{lines}</code>
          </a>
          <Tooltip content="Открыть на GitHub" side="left">
            <a className="search-result-gh" href={hit.github_url} target="_blank" rel="noopener noreferrer"
              aria-label={`Открыть на GitHub ${hit.path}, строки ${lines}`}>
              <Icon name="external" strokeWidth={1.5} />
            </a>
          </Tooltip>
        </div>
        <pre className="search-preview"><code><Fragments parts={hit.fragments} /></code></pre>
      </li>
    );
  });
}

function commonFolderPrefix(paths) {
  const dirs = paths.map((p) => {
    const idx = p.lastIndexOf('/');
    return idx >= 0 ? p.slice(0, idx).split('/') : [];
  });
  if (dirs.length < 2) return '';
  let shared = dirs[0];
  for (let i = 1; i < dirs.length && shared.length; i += 1) {
    let k = 0;
    while (k < shared.length && k < dirs[i].length && shared[k] === dirs[i][k]) k += 1;
    shared = shared.slice(0, k);
  }
  return shared.length ? `${shared.join('/')}/` : '';
}

function CollapsibleMapSection({ title, count, description, ordered = false, defaultOpen = true, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={`map-section${open ? ' is-open' : ''}`}>
      <button className="map-section-toggle" type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <Icon name="chevron" className="map-section-chevron" strokeWidth={1.5} />
        <span className="map-section-title">{title}</span>
        {count > 0 && <span className="map-section-count">{count}</span>}
      </button>
      {open && (
        <div className="map-section-body">
          {description && <p className="map-section-desc"><InlineCode text={description} /></p>}
          {ordered ? <div className="map-ordered-wrap">{children}</div> : children}
        </div>
      )}
    </section>
  );
}

function MapRow({ source, description, openSource, roles, prefix = '', index = null }) {
  const lines = source.start_line === source.end_line ? String(source.start_line) : `${source.start_line}–${source.end_line}`;
  const slash = source.path.lastIndexOf('/');
  const fileName = source.path.slice(slash + 1);
  const rawFolder = slash >= 0 ? source.path.slice(0, slash + 1) : '';
  const relFolder = prefix && rawFolder.startsWith(prefix) ? rawFolder.slice(prefix.length) : rawFolder;
  const trimmedFolder = relFolder.replace(/\/$/, '');
  const role = roles?.get?.(source.path);

  return (
    <li className="map-row">
      <div className="map-row-main">
        <Tooltip content={source.path} side="left" delay={500}>
          <a className="map-row-link" href={source.file_url} onClick={(event) => followLink(event, openSource)}>
            {index !== null
              ? <span className="map-row-index">{index}</span>
              : role
                ? <i className={`map-role-dot role-dot role-${role}`} aria-hidden="true" />
                : <Icon name="file" className="map-row-icon" strokeWidth={1.5} />}
            <span className="map-row-text">
              <span className="map-row-file-line">
                <span className="map-row-file">{fileName}</span>
                {trimmedFolder && <span className="map-row-folder">{trimmedFolder}</span>}
              </span>
              {description && <span className="map-row-desc"><InlineCode text={description} /></span>}
            </span>
            <code className="map-row-lines">{lines}</code>
          </a>
        </Tooltip>
        <Tooltip content="Открыть на GitHub" side="left">
          <a className="map-row-gh" href={source.github_url} target="_blank" rel="noopener noreferrer"
            aria-label={`Открыть на GitHub ${source.path}, строки ${lines}`}>
            <Icon name="external" strokeWidth={1.5} />
          </a>
        </Tooltip>
      </div>
    </li>
  );
}

const guideSections = [
  ['entry_points', 'Точки входа', 'ul'],
  ['central_modules', 'Ключевые модули', 'ul'],
  ['reading_order', 'Порядок чтения', 'ol'],
];

export function GuideResults({ guide, openSource, graphDemo = false, roles = null }) {
  if (!graphDemo) {
    return guideSections.map(([key, title, List]) => {
      const items = guide[key];
      if (!items.length) return null;

      return (
        <section className="question-entry" key={key}>
          <h3>{title === 'Ключевые модули' ? 'Центральные модули' : title}</h3>
          <List className="question-sources" role="list">
            {items.map(({ source, description }) => (
              <SourceItem key={source.file_url} source={source} openSource={openSource} description={description} />
            ))}
          </List>
        </section>
      );
    });
  }
  const allPaths = guideSections.flatMap(([key]) => (guide[key] ?? []).map((item) => item.source.path));
  const shared = commonFolderPrefix(allPaths);
  return guideSections.map(([key, title, List]) => {
    const items = guide[key];
    if (!items.length) return null;
    const isOrdered = List === 'ol';
    return (
      <CollapsibleMapSection key={key} title={title} count={items.length} ordered={isOrdered} defaultOpen>
        <List className="map-rows" role="list">
          {items.map(({ source, description }, idx) => (
            <MapRow
              key={source.file_url}
              source={source}
              description={description}
              openSource={openSource}
              roles={roles}
              prefix={shared}
              index={isOrdered ? idx + 1 : null}
            />
          ))}
        </List>
      </CollapsibleMapSection>
    );
  });
}
