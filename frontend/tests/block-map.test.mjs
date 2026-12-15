import assert from 'node:assert/strict';
import test from 'node:test';

import {
  blockCard, blockId, blockLinks, blockRows, blockSize, buildBlocks, bundleEdges, layoutBlocks, strongLinks, wrapText,
} from '../../codemap/static/block-map.mjs';

const edge = (source, target) => ({ source, target, lines: [1], names: ['x'], uses: [] });
const paths = [
  'app/cli.py', 'app/main.py', 'core/engine.py', 'core/rules.py', 'data/models.py', 'data/store.py', 'tests/test_engine.py',
];
const edges = [
  edge('app/main.py', 'app/cli.py'), edge('app/cli.py', 'core/engine.py'), edge('app/main.py', 'core/engine.py'),
  edge('core/engine.py', 'core/rules.py'), edge('core/engine.py', 'data/store.py'), edge('core/rules.py', 'data/models.py'),
  edge('data/store.py', 'data/models.py'), edge('data/models.py', 'core/rules.py'), edge('tests/test_engine.py', 'core/engine.py'),
];
const groupOf = (path) => path.split('/')[0];
const roleOf = (path) => (path.startsWith('tests/') ? 'test' : path.startsWith('data/') ? 'data' : 'core');
const build = () => buildBlocks(paths, edges, { groupOf, labelOf: (key) => key, roleOf, numbers: new Map([['app/main.py', 1]]) });

test('blocks take their files, the role of most of them and put tests last', () => {
  const blocks = build();
  assert.deepEqual(blocks.map((block) => block.key), ['app', 'core', 'data', 'tests']);
  assert.deepEqual(blocks[0].paths, ['app/main.py', 'app/cli.py']); // the file to read first stands first
  assert.equal(blocks[0].number, 1);
  assert.equal(blocks[2].role, 'data');
  assert.ok(blocks[3].testsOnly);
});

test('imports between blocks are counted, imports inside a block are not', () => {
  const links = blockLinks(edges, groupOf);
  const count = (from, to) => links.find((link) => link.from === from && link.to === to)?.count ?? 0;
  assert.equal(count('app', 'core'), 2);
  assert.equal(count('core', 'data'), 2);
  assert.equal(count('data', 'core'), 1);
  assert.equal(count('core', 'core'), 0);
});

test('arrows into closed blocks are joined, open blocks keep their own files', () => {
  const closed = bundleEdges(edges, groupOf, new Set());
  const arrow = closed.find((bundle) => bundle.source === blockId('app') && bundle.target === blockId('core'));
  assert.equal(arrow.count, 2);
  const half = bundleEdges(edges, groupOf, new Set(['app']));
  assert.ok(half.some((bundle) => bundle.source === 'app/cli.py' && bundle.target === blockId('core')));
  assert.ok(!half.some((bundle) => bundle.source === blockId('app')));
  assert.equal(bundleEdges(edges, groupOf, new Set(['app', 'core', 'data', 'tests'])).length, 0);
});

test('a block stands above what it mostly imports, even when two blocks import each other', () => {
  const rows = blockRows(build(), blockLinks(edges, groupOf));
  assert.deepEqual(rows, [['app'], ['core'], ['data', 'tests']]);
});

test('a long chain of blocks is squeezed into a few rows', () => {
  const chain = Array.from({ length: 9 }, (_, index) => ({ key: `b${index}`, testsOnly: false }));
  const links = chain.slice(1).map((block, index) => ({ from: `b${index}`, to: block.key, count: 1 }));
  const rows = blockRows(chain, links);
  assert.ok(rows.length <= 3);
  assert.equal(rows.flat().length, 9);
});

test('the map is repeatable and neither blocks nor files overlap, closed or open', () => {
  const blocks = build();
  const links = blockLinks(edges, groupOf);
  for (const open of [new Set(), new Set(['core']), new Set(['app', 'core', 'data', 'tests'])]) {
    const { centres, files } = layoutBlocks(blocks, links, open);
    assert.deepEqual(layoutBlocks(blocks, links, open), { centres, files });
    const boxes = blocks.map((block) => ({ ...centres.get(block.key), ...blockSize(block, open.has(block.key)) }));
    boxes.forEach((a, index) => boxes.slice(index + 1).forEach((b) => {
      assert.ok(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.y - b.y) >= (a.h + b.h) / 2, 'blocks overlap');
    }));
    assert.equal(files.size, blocks.filter((block) => open.has(block.key)).reduce((sum, block) => sum + block.paths.length, 0));
  }
});

test('a small map shows every arrow, a dense one only the main arrows and none of the tests', () => {
  const link = (from, to, count) => ({ id: `${from}>${to}`, from, to, count });
  assert.equal(strongLinks([link('a', 'b', 1), link('b', 'c', 1)]).size, 2);
  const many = Array.from({ length: 5 }, (_, index) => ['x', 'y', 'z'].map((to, rank) => link(`s${index}`, to, 3 - rank))).flat();
  const strong = strongLinks([...many, link('tests', 'x', 40)], (key) => key === 'tests');
  assert.ok(strong.has('s0>x') && strong.has('s0>y'));
  assert.ok(!strong.has('s0>z') && !strong.has('tests>x'));
});

test('text of a card is wrapped, shortened and safe inside the picture', () => {
  assert.deepEqual(wrapText('Разбор входных файлов проекта', 14, 2), ['Разбор входных', 'файлов проекта']);
  assert.ok(wrapText('очень длинное описание которое не помещается в две строки никак', 12, 2)[1].endsWith('…'));
  const colors = { surface: '#fff', ink: '#222', muted: '#666', accent: '#333', line: '#eee' };
  const svg = blockCard({ title: '<A&B>', description: '', paths: ['a/b.py'], number: 1 }, { colors, number: 1, found: 1 });
  assert.ok(svg.includes('&#60;A&#38;B&#62;'));
  assert.ok(svg.includes('1 файл · найдено: 1'));
});
