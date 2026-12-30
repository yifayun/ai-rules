import test from 'node:test';
import assert from 'node:assert/strict';
import { posix } from 'node:path';
import { runInNewContext } from 'node:vm';
import { apply } from '../index.js';
import { panel } from './fixture.js';

const cwd = '/project';
const rule = '.cursor/rules/ui.mdc';
const read = path => ({ action: 'read', path });
const list = { action: 'list' };

// An in-memory daemon: neither host can see the other's files or the local disk.
function machine() {
  const entries = new Map();
  let revision = 0;
  function put(name, content = '', type = 'file', nlink = 1) {
    const path = posix.resolve(cwd, name);
    if (path !== cwd && !entries.has(posix.dirname(path))) put(posix.dirname(path), '', 'directory');
    const bytes = Buffer.from(content);
    entries.set(path, { type, version: `rev-${++revision}`, bytes, size: bytes.length, nlink, ino: revision });
  }
  put(cwd, '', 'directory');
  const state = { put, entries, reads: [], writes: [], allowed: true };
  const meta = path => {
    const item = entries.get(path);
    if (item) return { type: item.type, size: item.size, version: item.version };
  };
  const files = {
    lstat: async path => meta(path),
    resolve: async path => ({ targetKey: path, displayPath: path }),
    processPath: target => target.targetKey,
    stat: async target => meta(target.targetKey),
    listDir: async target => [...entries].filter(([p]) => posix.dirname(p) === target.targetKey)
      .map(([p, item]) => ({ name: posix.basename(p), type: item.type })),
    async readBytes(target, signal, maxBytes) {
      signal.throwIfAborted();
      const path = target.targetKey;
      state.reads.push([path, maxBytes]);
      const { bytes } = entries.get(path);
      if (bytes.length > maxBytes) throw Object.assign(new Error(), { code: 'FS_TOO_LARGE' });
      return Uint8Array.from(bytes);
    },
    async writeBytes(target, bytes, intent, signal, policy) {
      signal.throwIfAborted();
      const path = target.targetKey;
      assert.equal(policy.workspaceRoot, cwd);
      assert.notEqual(policy.mode, 'read-only');
      assert.equal(entries.get(posix.dirname(path))?.type, 'directory');
      await state.race?.();
      const old = entries.get(path);
      if (intent.kind === 'createIfAbsent' ? old : !old || old.version !== intent.version) {
        throw Object.assign(new Error(), { code: 'FS_STALE_VERSION' });
      }
      state.writes.push({ path, intent });
      put(path, bytes);
      return { operation: old ? 'update' : 'create', version: entries.get(path).version };
    },
  };
  const fs = {
    async mkdir(path) {
      if (entries.has(path)) throw Object.assign(new Error(), { code: 'EEXIST' });
      assert.equal(entries.get(posix.dirname(path))?.type, 'directory');
      put(path, '', 'directory');
    },
    async lstat(path) {
      const item = entries.get(path);
      if (!item) throw Object.assign(new Error(), { code: 'ENOENT' });
      return { ...item, dev: 1, isFile: () => item.type === 'file', isDirectory: () => item.type === 'directory' };
    },
  };
  return Object.assign(state, { files, fs });
}

function setup(t) {
  const a = machine(), b = machine();
  const machines = new Map([['a', a], ['b', b]]);
  const session = { target: { host: 'a', cwd }, mode: 'workspace-write' };
  const agent = { session }, hooks = {}, calls = [];
  let command;
  const execHosts = {
    handle: id => id,
    get(id) {
      if (!machines.has(id)) throw new Error('unregistered');
      return { handle: id, displayName: id };
    },
    define(fn, { result, handlers = {} }) {
      const run = runInNewContext(`(${fn.toString()})`, {});
      return async (id, args, { signal, sandbox }) => {
        signal.throwIfAborted();
        calls.push({ id, args, sandbox });
        const host = machines.get(id);
        if (host.offline) throw new Error('disconnected');
        const origin = Object.fromEntries(Object.entries(handlers).map(([key, handler]) =>
          [key, async data => handler(structuredClone(data), signal)]));
        const reply = await run(structuredClone(args), {
          files: host.files, fs: host.fs, signal, path: posix, origin, cwd: '/daemon', platform: 'linux',
          limits: { maxMessageBytes: 8 * 1024 * 1024 },
          sandbox: { ...sandbox, async canWrite(path) {
            await host.onCheck?.(path);
            return host.allowed && path.startsWith(cwd) && sandbox.mode !== 'read-only';
          } },
        });
        await host.beforeReply?.(args, signal);
        const value = structuredClone(host.corrupt ? host.corrupt(reply) : reply);
        const parsed = result.safeParse(value);
        assert.ok(parsed.success, 'invalid daemon reply');
        return parsed.data;
      };
    },
  };
  const ctx = {
    get: key => ({ execHosts, toolExecHosts: { selectionOf: s => s.target } })[key],
    commands: { register(def) { command = def; } },
    workingDirectory: { host: s => s.directory, get: () => 'C:\\local' },
    sandboxPolicy: { resolve: ({ session: s }) => ({ mode: s.mode, workspaceRoot: 'C:\\local', additionalWritableRoots: ['C:\\extra'] }) },
    on(name, fn) { hooks[name] = fn; },
  };
  apply(ctx);
  t.after(hooks.dispose);
  const signal = new AbortController().signal;
  return {
    session, a, b, calls, machines, agent, command, dispose: hooks.dispose,
    async call(request) {
      const reply = await command.handler({ rawInput: JSON.stringify(request), agent, signal });
      return JSON.parse(reply.text);
    },
  };
}

test('remote list never transfers bodies; only opening one file checks its encoding', async t => {
  const { a, calls, call } = setup(t);
  a.put('AGENTS.md', '\ufeffremote\r\n');
  a.put('CLAUDE.md', 'linked', 'symlink');
  a.put('agents.md', 'hardlinked', 'file', 2);
  a.put('.cursorrules', 'a'.repeat(65537));
  a.put('.cursor/rules/bad.mdc', [255]);
  a.put(rule, '---\nglobs: src/*.ts\n---\nui');
  const state = await call(list);
  assert.deepEqual(a.reads, []);
  assert.deepEqual(state.files, [{ path: 'AGENTS.md' }, { path: '.cursor/rules/bad.mdc' }, { path: rule }]);
  assert.deepEqual(Object.fromEntries(state.warnings.map(w => [w.path, w.code])), {
    'CLAUDE.md': 'unsafe', 'agents.md': 'unsafe', '.cursorrules': 'large',
  });
  assert.equal((await call(read('AGENTS.md'))).text, 'remote\n');
  assert.deepEqual(a.reads, [['/project/AGENTS.md', 65536]]);
  assert.equal((await call(read('.cursor/rules/bad.mdc'))).error, 'encoding');
  assert.equal((await call(read('CLAUDE.md'))).error, 'unsafe');
  assert.equal((await call(read('claude.md'))).version, null);
  for (const path of ['../AGENTS.md', '/AGENTS.md', '.cursor/rules/NUL.mdc', '.cursor/rules/../x.mdc']) {
    assert.equal((await call(read(path))).error, 'path');
  }
  assert.ok(calls.every(c => c.id === 'a' && c.sandbox.workspaceRoot === cwd && !c.sandbox.additionalWritableRoots?.length));
});

test('same remote directory on two hosts never shares document versions', async t => {
  const { session, a, b, call } = setup(t);
  a.put('AGENTS.md', 'first'); b.put('AGENTS.md', 'second');
  const first = await call({ ...read('AGENTS.md'), host: 'b', cwd: '/other' });
  assert.equal(first.text, 'first');
  session.target = { host: 'b', cwd };
  const second = await call(read('AGENTS.md'));
  assert.notEqual(first.workspace, second.workspace);
  assert.notEqual(first.version, second.version);
  assert.equal(second.text, 'second');
  assert.ok(!('last' in await call(list)));
  assert.equal((await call({ ...read('AGENTS.md'), workspace: first.workspace })).error, 'workspace');
  session.directory = { id: 'b', cwd }; session.target = undefined;
  assert.deepEqual(await call(read('AGENTS.md')), second);
  session.directory.cwd = '/other';
  assert.equal((await call(save(second, 'stale'))).error, 'workspace');
});

test('an explicit reload sees current content', async t => {
  const { a, call } = setup(t);
  a.put(rule, 'first');
  assert.equal((await call(read(rule))).text, 'first');
  a.put(rule, 'second');
  assert.equal((await call(read(rule))).text, 'second');
  a.offline = true;
  assert.equal((await call(read(rule))).error, 'remote');
});

test('linked parents, late replies, missing registrations and malformed results fail closed', async t => {
  const { a, session, call, machines } = setup(t);
  a.put('AGENTS.md', 'initial'); a.put(rule, 'hidden'); a.put('.cursor', '', 'symlink');
  assert.equal((await call(read(rule))).error, 'unsafe');
  assert.deepEqual((await call(list)).files, [{ path: 'AGENTS.md' }]);
  a.beforeReply = () => { session.target.host = 'b'; };
  assert.equal((await call(read('AGENTS.md'))).error, 'workspace');
  session.target.host = 'a'; a.beforeReply = undefined;
  a.corrupt = reply => ({ ...reply, files: [{ path: '../AGENTS.md' }] });
  assert.equal((await call(list)).error, 'remote');
  a.corrupt = undefined;
  machines.delete('a');
  assert.equal((await call(list)).error, 'remote');
});

const save = (doc, text) => ({ ...doc, action: 'save', text });
async function editor(t, api) {
  const ui = await panel(t, async (_, line, attachments, signal) => {
    const rawInput = line.slice(api.command.name.length + 2);
    const result = await api.command.handler({ agent: api.agent, rawInput, signal, attachments });
    return { ok: true, value: { result } };
  });
  await ui.click('规则');
  assert.equal(ui.error, '');
  await ui.click('AGENTS.md');
  return ui;
}

test('remote panel saves twice, preserves BOM and CRLF, reloads and keeps a conflicting draft', async t => {
  const api = setup(t);
  const { a } = api;
  a.put('AGENTS.md', '\ufefforiginal\r\n');
  const ui = await editor(t, api);
  assert.equal(ui.draft, 'original\n');
  for (const value of ['第一版', '第二版']) {
    ui.edit(value + '\n');
    await ui.click('保存');
    assert.equal(ui.error, ''); assert.match(ui.status, /已保存/);
    assert.equal(a.entries.get('/project/AGENTS.md').bytes.toString(), '\ufeff' + value + '\r\n');
    await ui.click('重新读取'); assert.equal(ui.draft, value + '\n');
  }
  ui.edit('草稿'); a.put('AGENTS.md', 'external');
  await ui.click('保存');
  assert.match(ui.error, /文件已变更/); assert.equal(ui.draft, '草稿');
  assert.equal(a.writes.length, 2);
  assert.ok(a.writes.every(w => w.intent.kind === 'replaceIfVersion'));
  assert.equal(a.entries.get('/project/AGENTS.md').bytes.toString(), 'external');
});

test('new remote MDC has protected creation and exact byte limit without parsing text', async t => {
  const { a, call } = setup(t);
  const doc = await call(read(rule));
  assert.equal(doc.version, null);
  assert.equal((await call(save(doc, '中'.repeat(24000)))).error, 'large');
  assert.equal((await call(save(doc, 'a\0b'))).error, 'encoding');
  assert.equal((await call(save(doc, '\ud800'))).error, 'encoding');
  assert.equal(a.entries.size, 1);
  const text = '---\nnot valid YAML';
  const created = await call(save(doc, text));
  assert.equal(created.text, text);
  assert.deepEqual(created, await call(read(rule)));
  assert.equal(a.writes[0].intent.kind, 'createIfAbsent');
  assert.equal((await call(save(doc, 'duplicate'))).error, 'conflict');
  assert.equal((await call(save(created, 'a'.repeat(65536)))).text?.length, 65536);
});

test('remote save rejects wrong workspace, changed host, forbidden paths and both read-only policies', async t => {
  const { session, a, b, call } = setup(t);
  const doc = await call(read('AGENTS.md'));
  assert.equal((await call(save({ ...doc, workspace: undefined }, 'draft'))).error, 'workspace');
  assert.equal((await call(save({ ...doc, path: '../AGENTS.md' }, 'draft'))).error, 'path');
  session.mode = 'read-only';
  assert.equal((await call(list)).readonly, true);
  assert.equal((await call(save(doc, 'draft'))).error, 'readonly');
  session.mode = 'workspace-write'; a.allowed = false;
  assert.equal((await call(list)).readonly, true);
  assert.equal((await call(save(doc, 'draft'))).error, 'readonly');
  a.allowed = true;
  assert.equal((await call(list)).readonly, false);
  session.target.host = 'b';
  assert.equal((await call(save(doc, 'draft'))).error, 'workspace');
  session.target.host = 'a';
  a.onCheck = () => { session.target.host = 'b'; };
  assert.equal((await call(save(doc, 'draft'))).error, 'workspace');
  assert.equal(a.writes.length + b.writes.length, 0);
});

test('version guard protects against a competing write during publication and unsafe replacement', async t => {
  const { a, call } = setup(t);
  a.put('AGENTS.md', 'original');
  const doc = await call(read('AGENTS.md'));
  a.race = () => a.put('AGENTS.md', 'external');
  assert.equal((await call(save(doc, 'draft'))).error, 'conflict');
  assert.equal((await call(read('AGENTS.md'))).text, 'external');
  a.put('AGENTS.md', 'linked', 'file', 2);
  assert.equal((await call(save(doc, 'draft'))).error, 'unsafe');
  assert.equal(a.writes.length, 0);
});

test('DSH file errors distinguish refused creates, sandbox denial and non-regular reads', async t => {
  const { a, call } = setup(t);
  const missing = await call(read('AGENTS.md'));
  assert.equal(missing.version, null);
  for (const [code, expected] of [['FS_NOT_OBSERVED', 'conflict'], ['FS_SANDBOX_DENIED', 'readonly']]) {
    a.race = () => { throw Object.assign(new Error(), { code }); };
    assert.equal((await call(save(missing, 'draft'))).error, expected, code);
  }
  assert.equal(a.writes.length, 0);
  a.put('AGENTS.md', 'original');
  a.files.readBytes = async () => { throw Object.assign(new Error(), { code: 'FS_NOT_REGULAR_FILE' }); };
  assert.equal((await call(read('AGENTS.md'))).error, 'unsafe');
  assert.deepEqual((await call(list)).files, [{ path: 'AGENTS.md' }]);
});

test('lost remote write receipt is never replayed and the panel retains the draft', async t => {
  const api = setup(t);
  const ui = await editor(t, api);
  ui.edit('保留草稿');
  api.a.beforeReply = args => { if (args.action === 'save') throw new Error('lost receipt'); };
  await ui.click('保存');
  assert.match(ui.error, /无法确认是否已保存/); assert.equal(ui.status, '');
  assert.equal(ui.draft, '保留草稿');
  assert.equal(api.a.writes.length, 1);
  assert.equal(api.calls.filter(c => c.args.action === 'save').length, 1);
});

test('offline read is actionable and a host switch after publication cannot report success', async t => {
  const api = setup(t);
  const ui = await editor(t, api);
  api.a.offline = true;
  await ui.click('重新读取'); assert.match(ui.error, /远程/);
  api.a.offline = false;
  ui.edit('draft');
  api.a.beforeReply = args => { if (args.action === 'save') api.session.target.host = 'b'; };
  await ui.click('保存');
  assert.match(ui.error, /无法确认是否已保存/); assert.equal(ui.draft, 'draft');
  assert.equal(api.a.writes.length, 1); assert.equal(api.b.writes.length, 0);
});

test('disposal aborts and drains outstanding reads', async t => {
  const { a, call, dispose } = setup(t);
  const started = Promise.withResolvers();
  let drained = false;
  a.beforeReply = async (_, signal) => {
    started.resolve();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    drained = true;
  };
  const readPending = call(list);
  await started.promise;
  await dispose();
  assert.equal(drained, true);
  assert.equal((await readPending).error, 'cancelled');
});

test('a linked parent or a read-only session detected during authorization blocks publication', async t => {
  const { a, call, session } = setup(t);
  a.put(rule, 'original');
  const doc = await call(read(rule));
  a.onCheck = () => { session.mode = 'read-only'; };
  assert.equal((await call(save(doc, 'draft'))).error, 'readonly');
  session.mode = 'workspace-write';
  let checks = 0;
  a.onCheck = () => { if (++checks === 2) a.put('.cursor', '', 'symlink'); };
  assert.equal((await call(save(doc, 'draft'))).error, 'unsafe');
  assert.equal(a.writes.length, 0);
});

test('a write-permission probe failure does not suppress readable text', async t => {
  const { a, call } = setup(t);
  a.onCheck = () => { throw Object.assign(new Error(), { code: 'EACCES' }); };
  a.put('AGENTS.md', 'readable');
  assert.equal((await call(read('AGENTS.md'))).text, 'readable');
  assert.equal((await call(list)).readonly, true);
});
