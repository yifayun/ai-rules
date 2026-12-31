import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inject } from '../index.js';
import { mountHost, panel, project } from './fixture.js';

function host(t, root) {
  const session = { root, mode: 'workspace-write' };
  return mountHost(t, session, {
    get: key => key === 'toolExecHosts' ? { selectionOf: s => s.toolHost } : undefined,
    workingDirectory: { get: s => s.root, host: s => s.remote },
    sandboxPolicy: { resolve: ({ session: s }) => ({ mode: s.mode, workspaceRoot: s.root }) },
  });
}

const list = { action: 'list' };
const read = path => ({ action: 'read', path });
const save = (doc, text) => ({ ...doc, action: 'save', text });

test('the editor registers a private RPC channel, not a chat command, model tool or prompt provider', async t => {
  const root = await project(t);
  const { registrations, hooks, channel, call } = host(t, root);
  assert.deepEqual(registrations, []);
  assert.deepEqual(Object.keys(hooks), ['dispose']);
  assert.ok(!inject.includes('commands') && !inject.includes('tools') && !inject.includes('systemPrompt'));
  assert.ok(inject.includes('connection') && inject.includes('sessionController'));
  assert.ok(channel && channel !== '/api');
  const state = await call(list);
  assert.deepEqual(state, { workspace: state.workspace, files: [], readonly: false, warnings: [] });
  assert.deepEqual(await readdir(root), []);
  await hooks.dispose();
  assert.deepEqual(await call(list), { error: 'cancelled' });
});

test('only list, read and guarded save are available on the file endpoint', async t => {
  const root = await project(t);
  const { call, lookups } = host(t, root);
  for (const request of ['not JSON', null, [], { action: 'delete' }, { action: 'apply' }]) {
    assert.deepEqual(await call(request), { error: 'invalid' });
  }
  assert.deepEqual(await call(list, { endpoint: 'other' }), { error: 'invalid' });
  assert.deepEqual(lookups, []);
  const path = 'AGENTS.md';
  assert.equal((await call({ ...read(path), action: 'save', text: 'x', version: null })).error, 'workspace');
  assert.equal((await call(read('../AGENTS.md'))).error, 'path');
  assert.deepEqual(await readdir(root), []);
});

test('only an authenticated live owner can resolve a session, including on read', async t => {
  const root = await project(t);
  const { call, account, lookups } = host(t, root);
  const marker = 'body must stay private';
  await writeFile(join(root, 'AGENTS.md'), marker);
  for (const peer of [null, {}, { principal: { kind: 'guest' }, signal: new AbortController().signal }]) {
    for (const request of [list, read('AGENTS.md'), { action: 'save', path: 'AGENTS.md', text: marker }]) {
      assert.deepEqual(await call(request, { peer }), { error: 'forbidden' });
    }
  }
  account.abort();
  assert.deepEqual(await call(list), { error: 'cancelled' });
  assert.deepEqual(lookups, []);
  assert.equal(await readFile(join(root, 'AGENTS.md'), 'utf8'), marker);
});

test('bad identities, missing sessions and session substitutions cannot select another workspace', async t => {
  const root = await project(t);
  const { invoke, ctx, lookups, call, session } = host(t, root);
  for (const id of ['', null, 42, '  ', '../other', 'x\0y']) {
    const reply = await invoke({ sessionId: id, request: list });
    assert.equal(reply.error.code, 'rules/invalid');
  }
  assert.deepEqual(lookups, []);
  const unknown = await invoke({ sessionId: 'absent', request: list });
  assert.equal(unknown.error.code, 'rules/session');
  ctx.sessionController.resolveAgent = async () => ({ agent: { id: 'different', session } });
  assert.deepEqual(await call(list), { error: 'session' });
});

test('closing the connection during session lookup prevents publication and private error details', async t => {
  const root = await project(t);
  const { call, ctx, account, session, invoke } = host(t, root);
  const doc = await call(read('CLAUDE.md'));
  const resolve = ctx.sessionController.resolveAgent;
  const ready = Promise.withResolvers(), pending = Promise.withResolvers();
  ctx.sessionController.resolveAgent = async id => { ready.resolve(); await pending.promise; return resolve(id); };
  const task = invoke({ sessionId: session.id, request: save(doc, 'private draft') });
  await ready.promise;
  account.abort(); pending.resolve();
  const reply = await task;
  assert.equal(reply.error.code, 'rules/cancelled');
  assert.doesNotMatch(JSON.stringify(reply), /private draft|CLAUDE/);
  assert.deepEqual(await readdir(root), []);
});

test('workspace switch, read-only mode and aborted operations do not publish', async t => {
  const root = await project(t);
  const { session, call } = host(t, root);
  const doc = await call(read('AGENTS.md'));
  session.mode = 'read-only';
  assert.equal((await call(list)).readonly, true);
  assert.equal((await call(save(doc, 'blocked'))).error, 'readonly');
  session.mode = 'workspace-write';
  const aborted = await call(save(doc, 'blocked'), { signal: AbortSignal.abort() });
  assert.equal(aborted.error, 'cancelled');
  session.root = await project(t);
  assert.equal((await call(save(doc, 'wrong project'))).error, 'workspace');
  assert.deepEqual(await readdir(root), []);
  assert.deepEqual(await readdir(session.root), []);
});

test('execution host selection cannot fall back to local files or override a conflicting host', async t => {
  const root = await project(t);
  const { session, call } = host(t, root);
  await writeFile(join(root, 'AGENTS.md'), 'local');
  const doc = await call(read('AGENTS.md'));
  session.toolHost = { host: 'a', cwd: '/project' };
  assert.equal((await call(list)).error, 'remote');
  assert.equal((await call(read(doc.path))).error, 'remote');
  assert.equal((await call(save(doc, 'remote'))).error, 'remote');
  session.remote = { id: 'a', cwd: '/project' };
  assert.equal((await call(list)).error, 'remote');
  for (const target of [{ host: 'b', cwd: '/project' }, { host: 'a', cwd: '/other' }]) {
    session.toolHost = target;
    assert.equal((await call(list)).error, 'workspace');
  }
  assert.equal(await readFile(join(root, doc.path), 'utf8'), 'local');
});

test('an unserved SSH workspace cannot be opened as a local directory', async t => {
  const { call } = host(t, 'ssh://demo/project');
  assert.equal((await call(list)).error, 'remote');
  assert.equal((await call(read('AGENTS.md'))).error, 'remote');
});

async function editor(t, root, onReply) {
  const api = host(t, root);
  const calls = [];
  const ui = await panel(t, async (channel, endpoint, payload, signal) => {
    calls.push(payload.request.action);
    const result = await api.rpc(channel, endpoint, payload, signal);
    onReply?.(payload.request.action, result, api.session);
    return result;
  });
  assert.deepEqual(calls, [], 'mount does no file I/O');
  await ui.click('规则');
  assert.equal(ui.opened, true);
  assert.deepEqual(calls, ['list']);
  return { ui, calls, session: api.session };
}

test('the panel shows only file operations; editing preserves even unfinished MDC text', async t => {
  const root = await project(t);
  const path = join(root, '.cursor/rules/组件.mdc');
  await mkdir(join(root, '.cursor/rules'), { recursive: true });
  await writeFile(path, '---\ninvalid: [\n');
  const { ui, calls } = await editor(t, root);
  assert.doesNotMatch(ui.content, /最近一次加载|命中|常驻|发送给模型|每次发消息/);
  await ui.click('组件.mdc');
  assert.equal(ui.draft, '---\ninvalid: [\n');
  ui.edit('  草稿原文\n');
  await ui.shortcut('s', 'ctrlKey');
  assert.equal(ui.status, '已保存');
  assert.equal(await readFile(path, 'utf8'), '  草稿原文\n');
  assert.equal(calls.filter(x => x === 'save').length, 1);
  await ui.click('返回列表');
  assert.equal(ui.draft, undefined);
  await ui.click('组件.mdc');
  assert.equal(ui.draft, '  草稿原文\n');
});

test('new Cursor document starts blank and is created only by Save', async t => {
  const root = await project(t);
  const { ui } = await editor(t, root);
  ui.name('frontend.mdc');
  await ui.click('打开或新建');
  assert.equal(ui.draft, '');
  assert.deepEqual(await readdir(root), []);
  ui.edit('plain text');
  await ui.shortcut('s', 'metaKey');
  assert.equal(await readFile(join(root, '.cursor/rules/frontend.mdc'), 'utf8'), 'plain text');
  await ui.click('返回列表');
  await ui.click('frontend.mdc');
  assert.equal(ui.draft, 'plain text');
});

test('the panel never offers to create a skipped file or write in read-only mode', async t => {
  const root = await project(t);
  await mkdir(join(root, 'AGENTS.md'));
  await writeFile(join(root, 'CLAUDE.md'), 'visible');
  const { ui, session } = await editor(t, root);
  assert.match(ui.content, /AGENTS.md/);
  assert.equal(ui.find('button', 'AGENTS.md'), undefined);
  session.mode = 'read-only';
  await ui.click('刷新列表');
  assert.equal(ui.find('button', '.cursorrules'), undefined);
  assert.equal(ui.find('input'), undefined);
  await ui.click('CLAUDE.md');
  assert.equal(ui.draft, 'visible');
  assert.equal(ui.find('textarea').props.readOnly, true);
  assert.ok(!ui.find('button', '保存') || ui.find('button', '保存').props.disabled);
});

test('save and reload use disk versions; a conflict or cancelled discard keeps the draft', async t => {
  const root = await project(t), file = join(root, '.cursorrules');
  const { ui } = await editor(t, root);
  await ui.click('.cursorrules');
  for (const value of ['初稿', '定稿']) {
    ui.edit(value);
    await ui.click('保存');
    assert.equal(ui.error, '');
    assert.equal(await readFile(file, 'utf8'), value);
    await ui.click('重新读取');
    assert.equal(ui.draft, value);
  }
  ui.edit('未保存');
  await writeFile(file, '外部编辑');
  await ui.click('保存');
  assert.match(ui.error, /文件已变更/);
  for (const action of ['返回列表', '重新读取', '关闭']) {
    await ui.click(action);
    assert.equal(ui.opened, true);
    assert.equal(ui.draft, '未保存');
  }
  assert.equal(await readFile(file, 'utf8'), '外部编辑');
});

test('a mismatched save receipt neither replaces the draft nor reports success', async t => {
  const root = await project(t);
  const { ui, calls } = await editor(t, root, (action, reply) => {
    if (action === 'save') reply.value.text = '过期正文';
  });
  await ui.click('.cursorrules');
  ui.edit('本次草稿');
  await ui.click('保存');
  assert.equal(ui.draft, '本次草稿');
  assert.equal(ui.status, '');
  assert.match(ui.error, /无法确认是否已保存/);
  assert.equal(calls.filter(x => x === 'save').length, 1);
  assert.equal(await readFile(join(root, '.cursorrules'), 'utf8'), '本次草稿');
});

test('a vanished file is not silently reclassified as a blank draft on open or reload', async t => {
  const root = await project(t), path = join(root, 'AGENTS.md');
  await writeFile(path, 'existing');
  const { ui } = await editor(t, root);
  await ui.click('AGENTS.md');
  assert.equal(ui.draft, 'existing');
  await unlink(path);
  await ui.click('重新读取');
  assert.equal(ui.draft, 'existing');
  assert.match(ui.error, /文件已不存在/);
  await ui.click('返回列表');
  await ui.click('AGENTS.md');
  assert.equal(ui.draft, undefined);
  assert.match(ui.error, /文件已不存在/);
  await ui.click('刷新列表');
  await ui.click('AGENTS.md');
  assert.equal(ui.draft, '');
  assert.deepEqual(await readdir(root), []);
});

test('switching project between save and refresh detaches the previous editor', async t => {
  const root = await project(t), other = await project(t);
  await writeFile(join(other, 'CLAUDE.md'), '另一项目');
  const { ui } = await editor(t, root, (action, _reply, session) => {
    if (action === 'save') session.root = other;
  });
  await ui.click('AGENTS.md');
  ui.edit('原项目');
  await ui.click('保存');
  assert.equal(ui.draft, undefined);
  assert.match(ui.status, /已保存到原项目/);
  assert.equal(await readFile(join(root, 'AGENTS.md'), 'utf8'), '原项目');
  await ui.click('CLAUDE.md');
  assert.equal(ui.draft, '另一项目');
  assert.equal(ui.status, '');
});

test('malformed refresh after a confirmed save keeps the new version usable', async t => {
  const root = await project(t);
  let corrupt = false;
  const { ui } = await editor(t, root, (action, reply) => {
    if (action === 'list' && corrupt) reply.value.files = [null];
  });
  await ui.click('.cursorrules');
  corrupt = true;
  ui.edit('已写入');
  await ui.click('保存');
  assert.match(ui.status, /已保存/);
  assert.match(ui.error, /无法读取/);
  assert.equal(ui.draft, '已写入');
  corrupt = false;
  ui.edit('后续修改');
  await ui.click('保存');
  assert.equal(ui.error, '');
  assert.equal(await readFile(join(root, '.cursorrules'), 'utf8'), '后续修改');
});
