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
import { useState } from 'react';
import { Fragments, Icon } from './icons.jsx';
import { followLink } from './api.js';
import { Tooltip } from './ui.jsx';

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

function AnswerContent({ text }) {
  const blocks = parseAnswerBlocks(text);
  return (
    <div className="question-answer">
      {blocks.map((block, index) => {
        if (block.type === 'ordered') {
          return (
            <ol className="answer-list" key={index}>
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex} value={Number(item.number)}><InlineCode text={item.text} /></li>
              ))}
            </ol>
          );
        }
        if (block.type === 'unordered') {
          return (
            <ul className="answer-list" key={index}>
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}><InlineCode text={item.text} /></li>
              ))}
            </ul>
          );
        }
        return <p key={index}><InlineCode text={block.text} /></p>;
      })}
    </div>
  );
}

function Entry({ title, text, sources, openSource, selected }) {
  return (
    <article className="question-entry">
      <h3>{title}</h3>
      <AnswerContent text={text} />
      {sources.length > 0 && (
        <div className="question-sources-block">
          <div className="question-sources-head">
            <span>Источники</span>
            <span className="sources-count">{sources.length}</span>
          </div>
          <ul className="question-sources" aria-label="Источники" role="list">
            {sources.map((source) => (
              <SourceItem key={source.file_url} source={source} openSource={openSource}
                active={isSourceActive(source, selected)} />
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}

export function HistoryEntries({ entries, openSource, selected }) {
  return entries.map(({ id, question, answer, sources }, index) => (
    <Entry key={id ?? `new-${index}`} title={question} text={answer ?? 'Недостаточно данных'} sources={sources}
      openSource={openSource} selected={selected} />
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
