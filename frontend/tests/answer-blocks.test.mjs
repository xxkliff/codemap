import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    contents: `
      import { createElement } from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { parseAnswerBlocks, HistoryEntries } from './src/discovery.jsx';
      export { parseAnswerBlocks };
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
const { parseAnswerBlocks, renderHistory } = compiled.exports;

test('parseAnswerBlocks splits intro prose, numbered list, and trailing paragraph', () => {
  const text = [
    'Проверка подписи выполняется в `verify_signature`:',
    '1. В `signer.py` объявлен `get_signature`.',
    '2. Там же `verify_signature` вызывает `hmac.compare_digest`.',
    '',
    'Конкретное место вызова не найдено.',
  ].join('\n');

  assert.deepEqual(parseAnswerBlocks(text), [
    { type: 'paragraph', text: 'Проверка подписи выполняется в `verify_signature`:' },
    {
      type: 'ordered',
      items: [
        { number: '1', text: 'В `signer.py` объявлен `get_signature`.' },
        { number: '2', text: 'Там же `verify_signature` вызывает `hmac.compare_digest`.' },
      ],
    },
    { type: 'paragraph', text: 'Конкретное место вызова не найдено.' },
  ]);
});

test('parseAnswerBlocks handles bullets, single paragraphs, and empty input', () => {
  assert.deepEqual(parseAnswerBlocks(''), []);
  assert.deepEqual(parseAnswerBlocks('Один абзац.'), [{ type: 'paragraph', text: 'Один абзац.' }]);
  assert.deepEqual(parseAnswerBlocks('- Первый\n• Второй'), [
    { type: 'unordered', items: [{ text: 'Первый' }, { text: 'Второй' }] },
  ]);
});

test('HistoryEntries marks only the matching source citation as active', () => {
  const html = renderHistory({
    selected: { path: 'src/itsdangerous/signer.py', range: [20, 28] },
    entries: [
      {
        id: 1,
        question: 'Где проверяется подпись?',
        answer: 'См. `verify_signature`.',
        sources: [
          {
            path: 'src/itsdangerous/signer.py',
            start_line: 20,
            end_line: 28,
            file_url: '/?file=src/itsdangerous/signer.py&start_line=20&end_line=28',
            github_url: 'https://github.com/pallets/itsdangerous/blob/abc/src/itsdangerous/signer.py#L20-L28',
          },
          {
            path: 'src/itsdangerous/signer.py',
            start_line: 36,
            end_line: 37,
            file_url: '/?file=src/itsdangerous/signer.py&start_line=36&end_line=37',
            github_url: 'https://github.com/pallets/itsdangerous/blob/abc/src/itsdangerous/signer.py#L36-L37',
          },
        ],
      },
    ],
  });

  assert.equal((html.match(/data-active="true"/g) ?? []).length, 1);
  assert.equal((html.match(/aria-current="location"/g) ?? []).length, 1);
  assert.match(html, /class="question-sources-head"><span>Источники<\/span><span class="sources-count">1 файл<\/span>/);
  assert.match(html, /<code class="question-source-path"><span class="question-source-file">signer\.py<\/span><span class="question-source-folder">src\/itsdangerous\/<\/span><\/code>/);
});
