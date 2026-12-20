import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { streamAnswer } from '../src/api.js';

const { outputFiles } = await build({
  stdin: {
    contents: `
      import { createElement } from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ActivityLog, formatDuration, pluralSteps, upsertStep } from './src/activity-log.jsx';
      import { HistoryEntries, groupSourcesByFile, highlightPythonLine, pluralFiles, stripRedundantHeading } from './src/discovery.jsx';
      export { formatDuration, pluralSteps, upsertStep, groupSourcesByFile, highlightPythonLine, pluralFiles, stripRedundantHeading };
      export const renderLog = (props) => renderToStaticMarkup(createElement(ActivityLog, props));
      export const renderHistory = (props) => renderToStaticMarkup(createElement(HistoryEntries, props));
    `,
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
  },
  bundle: true,
  format: 'cjs',
  jsx: 'automatic',
  platform: 'node',
  write: false,
});
const compiled = { exports: {} };
new Function('require', 'module', 'exports', outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const {
  formatDuration, pluralSteps, upsertStep, groupSourcesByFile, highlightPythonLine, pluralFiles, stripRedundantHeading, renderLog, renderHistory,
} = compiled.exports;

function eventStream(text, size = 19) {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({
    start(controller) {
      for (let start = 0; start < bytes.length; start += size) controller.enqueue(bytes.slice(start, start + size));
      controller.close();
    },
  }));
}

test('streamAnswer dispatches step events and attaches code/trace on error', async (context) => {
  const events = [];
  const step1 = { id: 'search', label: 'Поиск по коду — найдено 3 фрагмента', status: 'done', from_index: true };
  const donePayload = { answer: 'Ответ', sources: [], status: 'ok', trace: { status: 'ok', duration_ms: 4200, steps: [step1] } };
  const errTrace = { status: 'model_unavailable', duration_ms: 1500, steps: [{ id: 'generating', label: 'Готовлю ответ', status: 'error' }] };

  const replies = [
    eventStream(
      `event: stage\ndata: {"stage":"searching"}\n\n`
      + `event: step\ndata: ${JSON.stringify({ step: step1 })}\n\n`
      + `event: done\ndata: ${JSON.stringify(donePayload)}\n\n`,
    ),
    eventStream(
      `event: error\ndata: ${JSON.stringify({ message: 'Ollama не отвечает', code: 'model_unavailable', trace: errTrace })}\n\n`,
    ),
  ];
  context.mock.method(globalThis, 'fetch', async () => replies.shift());

  const result = await streamAnswer('http://127.0.0.1/question/stream', { question: 'q' }, () => {}, undefined, (ev) => events.push(ev));
  assert.deepEqual(result, donePayload);
  assert.equal(events.length, 2);
  assert.deepEqual(events[1], { type: 'step', step: step1 });

  await assert.rejects(
    () => streamAnswer('http://127.0.0.1/question/stream', { question: 'q' }, () => {}),
    (err) => err.message === 'Ollama не отвечает' && err.code === 'model_unavailable' && err.trace.status === 'model_unavailable',
  );
});

test('ActivityLog formats summaries, running shimmer, clickable items, and hides when empty', () => {
  assert.equal(formatDuration(12400), '12 с');
  assert.equal(formatDuration(65000), '1 м 05 с');
  assert.equal(pluralSteps(1), '1 этап');
  assert.equal(pluralSteps(3), '3 этапа');
  assert.equal(pluralSteps(5), '5 этапов');

  const updated = upsertStep(
    [{ id: 'search', label: 'Поиск', status: 'running' }],
    { id: 'search', label: 'Поиск — 4 фрагмента', status: 'done' },
  );
  assert.equal(updated.length, 1);
  assert.equal(updated[0].status, 'done');

  assert.equal(renderLog({ trace: null, running: false }), '');

  const runningHtml = renderLog({
    running: true,
    startedAt: Date.now() - 3000,
    steps: [
      { id: 'search', label: 'Поиск по коду — найдено 4 фрагмента', status: 'done', detail: 'поиск по словам (fallback) · из индекса' },
      { id: 'generating', label: 'Готовлю ответ', status: 'running' },
    ],
    expanded: true,
  });
  assert.match(runningHtml, /activity-label is-running">Готовлю ответ/);
  assert.match(runningHtml, /поиск по словам \(fallback\) · из индекса/);

  const doneHtml = renderLog({
    running: false,
    defaultExpanded: true,
    openSource: () => {},
    trace: {
      status: 'ok',
      duration_ms: 12000,
      steps: [
        { id: 'search', label: 'Поиск по коду — найдено 8 фрагментов', status: 'done', detail: 'из индекса' },
        {
          id: 'context',
          label: 'В контекст добавлены serializer.py, signer.py',
          status: 'done',
          items: [{ path: 'src/itsdangerous/serializer.py', start_line: 7, end_line: 11, file_url: '/?file=src/itsdangerous/serializer.py&start_line=7&end_line=11' }],
        },
        { id: 'verifying', label: 'Проверены ссылки на строки — 2', status: 'done' },
      ],
    },
  });
  assert.match(doneHtml, /Готово за 12 с · 3 этапа/);
  assert.doesNotMatch(doneHtml, /is-running/);
  assert.match(doneHtml, /serializer\.py:7–11/);
});

test('stripRedundantHeading removes question-echoing heading and keeps substantive headings', () => {
  assert.equal(
    stripRedundantHeading('## Где определён `URLSafeSerializer`\n\nКласс объявлен в `url_safe.py`.', 'Где определён URLSafeSerializer?'),
    'Класс объявлен в `url_safe.py`.',
  );
  assert.equal(
    stripRedundantHeading('## Архитектура подписи\n\nИспользуется `Signer`.', 'Где определён URLSafeSerializer?'),
    '## Архитектура подписи\n\nИспользуется `Signer`.',
  );
});

test('highlightPythonLine colours keywords, functions, strings, numbers, and comments', () => {
  const parts = highlightPythonLine('def verify(x): return check("ok", 42)  # done');
  const tagged = parts.filter((p) => p.kind).map((p) => [p.text, p.kind]);
  assert.deepEqual(tagged, [
    ['def', 'keyword'],
    ['verify', 'function'],
    ['return', 'keyword'],
    ['check', 'function'],
    ['"ok"', 'string'],
    ['42', 'number'],
    ['# done', 'comment'],
  ]);
});

test('HistoryEntries renders safe Markdown, syntax highlight, inline citations, collapsible footers, and distinct states', () => {
  const grouped = groupSourcesByFile([
    { path: 'src/a.py', start_line: 1, end_line: 5, file_url: '/a1', github_url: 'https://g/a1' },
    { path: 'src/a.py', start_line: 10, end_line: 12, file_url: '/a2', github_url: 'https://g/a2' },
    { path: 'src/b.py', start_line: 2, end_line: 2, file_url: '/b1', github_url: 'https://g/b1' },
  ]);
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].ranges.length, 2);

  const longCode = Array.from({ length: 15 }, (_, idx) => `line_${idx} = ${idx}`).join('\n');
  const html = renderHistory({
    openSource: () => {},
    onRetry: () => {},
    onOpenModelSettings: () => {},
    entries: [
      {
        id: 1,
        question: 'Где определён URLSafeSerializer?',
        answer: [
          '## Где определён `URLSafeSerializer`',
          '',
          'Объявлен в `src/itsdangerous/url_safe.py` и реэкспортируется из `src/itsdangerous/__init__.py`.',
          '',
          '```python',
          'very_long_identifier_name = URLSafeSerializer("secret-key")  # sign',
          '```',
          '',
          '```python',
          longCode,
          '```',
          '',
          '<script>alert(1)</script>',
        ].join('\n'),
        status: 'ok',
        trace: { status: 'ok', duration_ms: 5100, steps: [{ id: 'search', label: 'Поиск', status: 'done' }] },
        sources: [
          { path: 'src/itsdangerous/__init__.py', start_line: 1, end_line: 13, file_url: '/?f=1', github_url: 'https://g/1' },
          { path: 'src/itsdangerous/__init__.py', start_line: 14, end_line: 17, file_url: '/?f=2', github_url: 'https://g/2' },
          { path: 'src/itsdangerous/url_safe.py', start_line: 41, end_line: 67, file_url: '/?f=3', github_url: 'https://g/3' },
        ],
      },
      { id: 2, question: 'Пустой поиск', answer: null, sources: [], status: 'no_matches' },
      { id: 3, question: 'Без подтверждения', answer: null, sources: [], status: 'unverified' },
      { id: 4, question: 'Нет модели', answer: null, sources: [], status: 'model_unavailable', errorMessage: 'Ollama не отвечает' },
      { id: 5, question: 'Старая запись', answer: null, sources: [] },
    ],
  });

  assert.equal(pluralFiles(1), '1 файл');
  assert.equal(pluralFiles(3), '3 файла');
  assert.equal(pluralFiles(5), '5 файлов');
  assert.match(html, /class="question-user-bubble">Где определён URLSafeSerializer\?<\/div>/);
  assert.doesNotMatch(html, /<h2>Где определён/);
  assert.match(html, /<span class="syntax-function">URLSafeSerializer<\/span>/);
  assert.match(html, /<span class="syntax-comment"># sign<\/span>/);
  assert.match(html, /Перенос/);
  assert.match(html, /Копировать/);
  assert.match(html, /Развернуть код \(ещё 5\)/);
  assert.match(html, /class="inline-cite"[^>]*>\[3\]<\/a>/);
  assert.match(html, /class="sources-count">2 файла<\/span>/);
  assert.match(html, /Ход работы.*5 с/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /question-source-row/);
  assert.match(html, /Нет совпадений в коде\./);
  assert.match(html, /Не удалось подтвердить ответ источниками\./);
  assert.match(html, /Модель недоступна/);
  assert.match(html, /Повторить/);
  assert.match(html, /Настройки моделей/);
  assert.match(html, /Недостаточно данных/);
});
