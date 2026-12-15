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
import { Fragments, Icon } from './icons.jsx';
import { followLink } from './api.js';

function SourceItem({ source, openSource, children, heading = false, description }) {
  const lines = source.start_line === source.end_line
    ? String(source.start_line)
    : `${source.start_line}–${source.end_line}`;

  const folder = source.path.slice(0, source.path.lastIndexOf('/') + 1);

  return (
    <li className="question-source">
      <a className="command question-file-link" href={source.file_url} onClick={(event) => followLink(event, openSource)}>
        <Icon name="file" />
        {heading ? <h3 className="search-result-title">{source.path}</h3> : <code className="question-source-path">{folder && <span className="question-source-folder">{folder}</span>}{source.path.slice(folder.length)}</code>}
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

function Entry({ title, text, sources, openSource }) {
  const fragments = text.split(/`([^`\n]+)`/);
  return (
    <article className="question-entry">
      <h3>{title}</h3>
      <p>{fragments.map((fragment, index) => (
        index % 2 === 0 ? fragment : <code key={index}>{fragment}</code>
      ))}</p>
      <ul className="question-sources" aria-label="Источники" role="list">
        {sources.map((source) => <SourceItem key={source.file_url} source={source} openSource={openSource} />)}
      </ul>
    </article>
  );
}

export function HistoryEntries({ entries, openSource }) {
  return entries.map(({ id, question, answer, sources }, index) => (
    <Entry key={id ?? `new-${index}`} title={question} text={answer ?? 'Недостаточно данных'} sources={sources} openSource={openSource} />
  ));
}

export function MapEntries({ groups, openSource }) {
  return groups.map(({ name, description, sources }, index) => (
    <Entry key={`${name}-${index}`} title={name} text={description} sources={sources} openSource={openSource} />
  ));
}

export function SearchResults({ hits, openSource }) {
  return hits.map((hit) => (
    <SourceItem key={hit.file_url} source={hit} openSource={openSource} heading>
      <pre className="search-preview"><code><Fragments parts={hit.fragments} /></code></pre>
    </SourceItem>
  ));
}

const guideSections = [
  ['entry_points', 'Точки входа', 'ul'],
  ['central_modules', 'Центральные модули', 'ul'],
  ['reading_order', 'Порядок чтения', 'ol'],
];

export function GuideResults({ guide, openSource }) {
  return guideSections.map(([key, title, List]) => {
    const items = guide[key];
    if (!items.length) return null;

    return (
      <section className="question-entry" key={key}>
        <h3>{title}</h3>
        <List className="question-sources" role="list">
          {items.map(({ source, description }) => (
            <SourceItem key={source.file_url} source={source} openSource={openSource} description={description} />
          ))}
        </List>
      </section>
    );
  });
}
