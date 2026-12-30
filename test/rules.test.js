import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, mkdir, symlink, link, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { project } from './fixture.js';
import { operate } from '../store.js';

const file = '.cursor/rules/ui.mdc';
const list = root => operate(root, { action: 'list' });
const read = (root, path) => operate(root, { action: 'read', path });
const save = (root, doc, text) => operate(root, { ...doc, text, action: 'save' });

test('list has no matching state, combined text budget or front matter validation', async t => {
  const root = await project(t);
  const raw = '---\nalwaysApply: maybe\n未写完的头部\n';
  for (const [path, text] of [['AGENTS.md', 'a'.repeat(65536)], ['CLAUDE.md', 'b'.repeat(65536)],
    ['.cursorrules', ''], [file, raw]]) await save(root, await read(root, path), text);
  const state = await list(root);
  assert.deepEqual(state.files, ['AGENTS.md', 'CLAUDE.md', '.cursorrules', file].map(path => ({ path })));
  assert.deepEqual(state.warnings, []);
  assert.equal((await read(root, file)).text, raw);
  assert.equal((await read(root, '.cursorrules')).text, '');
});

test('new files round-trip; versions protect external edits and duplicate creation', async t => {
  const root = await project(t);
  const empty = await read(root, file);
  assert.equal(empty.version, null);
  assert.deepEqual(await readdir(root), []);
  const created = await save(root, empty, 'A');
  assert.equal((await read(root, file)).text, 'A');
  await assert.rejects(save(root, empty, 'B'), { code: 'conflict' });
  await writeFile(join(root, file), 'external');
  await assert.rejects(save(root, created, 'C'), { code: 'conflict' });
  assert.equal(await readFile(join(root, file), 'utf8'), 'external');
  assert.deepEqual(await readdir(join(root, '.cursor/rules')), ['ui.mdc']);
});

test('preserves BOM, CRLF, lower-case names and root file uniqueness', async t => {
  const root = await project(t);
  const path = 'agents.md';
  await writeFile(join(root, path), '\ufeffA\r\n');
  const state = await list(root);
  assert.equal(state.files.length, 1);
  const doc = await read(root, state.files[0].path);
  assert.equal(doc.text, 'A\n');
  await save(root, doc, 'B\n');
  assert.equal(await readFile(join(root, path), 'utf8'), '\ufeffB\r\n');
});

test('rejects unlisted paths, hardlinks and directory junctions without following them', async t => {
  const root = await project(t);
  const other = await project(t);
  for (const path of ['../AGENTS.md', 'docs/AGENTS.md', '.cursor/rules/../x.mdc', '.cursor/rules/AUX.mdc', '.cursor/rules/x:y.mdc', 'x.md', 'AGENTS.md\n']) {
    await assert.rejects(read(root, path), { code: 'path' });
  }
  await mkdir(join(other, 'rules'));
  await symlink(other, join(root, '.cursor'), 'junction');
  await assert.rejects(read(root, file), { code: 'unsafe' });
  await writeFile(join(other, 'note.md'), 'other');
  await link(join(other, 'note.md'), join(root, 'CLAUDE.md'));
  await assert.rejects(read(root, 'CLAUDE.md'), { code: 'unsafe' });
  const state = await list(root);
  assert.deepEqual(state.files, []);
  assert.ok(state.warnings.some(w => w.path === 'CLAUDE.md' && w.code === 'unsafe'));
  assert.ok(state.warnings.some(w => w.path === '.cursor/rules/' && w.code === 'unsafe'));
});

test('rejects wrong project, conflicting writers and oversized writes', async t => {
  const root = await project(t);
  const doc = await read(root, 'AGENTS.md');
  await assert.rejects(save(await project(t), doc, 'A'), { code: 'workspace' });
  await assert.rejects(save(root, doc, '中'.repeat(24000)), { code: 'large' });
  const results = await Promise.allSettled(['A', 'B'].map(text => save(root, doc, text)));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
});

test('listing keeps independent files and defers encoding checks until open', async t => {
  const root = await project(t);
  await writeFile(join(root, 'AGENTS.md'), 'A');
  await writeFile(join(root, 'CLAUDE.md'), 'A');
  await writeFile(join(root, '.cursorrules'), Buffer.from([255]));
  const state = await list(root);
  assert.deepEqual(state.files, [{ path: 'AGENTS.md' }, { path: 'CLAUDE.md' }, { path: '.cursorrules' }]);
  assert.deepEqual(state.warnings, []);
  await assert.rejects(read(root, '.cursorrules'), { code: 'encoding' });
  await writeFile(join(root, '.cursorrules'), 'B'.repeat(65537));
  await assert.rejects(read(root, '.cursorrules'), { code: 'large' });
});
