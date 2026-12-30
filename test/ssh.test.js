import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.js';

const root = 'ssh://demo/project';
const mdc = '.cursor/rules/sample.mdc';
const read = path => ({ action: 'read', path });
const save = (doc, text) => ({ ...doc, action: 'save', text });

// An SSH workspace has URI targets and provider metadata, not Node inode/link counts.
function mount(t) {
  const session = { root, mode: 'workspace-write' };
  const rows = new Map();
  const reads = [], writes = [];
  function put(path, value, type = 'file') {
    const bytes = Buffer.from(value);
    rows.set(root + (path ? '/' + path : ''), { type, bytes, version: `0:${bytes.length}:1` });
  }
  put('', '', 'directory');
  const target = path => ({ displayPath: path, targetKey: path });
  const info = path => {
    const row = rows.get(path);
    if (row) return { type: row.type, version: row.version, size: row.bytes.length };
  };
  const files = {
    resolve: async path => target(path), processPath: file => file.displayPath,
    contains: (base, file) => file.displayPath === base.displayPath || file.displayPath.startsWith(base.displayPath + '/'),
    lstat: async path => info(path), stat: async file => info(file.displayPath),
    async listDir(dir) {
      const prefix = dir.displayPath + '/';
      return [...rows.keys()].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
        .map(path => ({ name: path.slice(prefix.length), target: target(path), ...info(path) }));
    },
    async readByteRange(file, { offset, length }, signal) {
      signal.throwIfAborted();
      reads.push(file.displayPath);
      return rows.get(file.displayPath).bytes.subarray(offset, offset + length);
    },
    async writeBytes(file, bytes, expected, signal, policy) {
      signal.throwIfAborted();
      const path = file.displayPath;
      assert.equal(policy.workspaceRoot, root);
      assert.equal(policy.sessionId, 'example-session');
      assert.equal(policy.mode, 'workspace-write');
      assert.equal(policy.additionalWritableRoots, undefined);
      const existing = rows.get(path);
      assert.deepEqual(expected, existing ? { kind: 'replaceIfVersion', version: existing.version } : { kind: 'createIfAbsent' });
      writes.push(path);
      if (path.endsWith('.mdc')) {
        put('.cursor', '', 'directory'); put('.cursor/rules', '', 'directory');
      }
      put(path.slice(root.length + 1), bytes);
      return { operation: existing ? 'update' : 'create', version: rows.get(path).version };
    },
  };
  let command;
  apply({
    commands: { register(def) { command = def; } },
    get: name => name === 'fs' ? files : undefined,
    workingDirectory: { host: () => undefined, get: () => session.root },
    sandboxPolicy: { resolve: () => ({ workspaceRoot: session.policyRoot ?? session.root, mode: session.mode, sessionId: 'example-session' }) },
    on(name, fn) { if (name === 'dispose') t.after(fn); },
  });
  const call = async data => JSON.parse((await command.handler({ agent: { session }, rawInput: JSON.stringify(data), signal: new AbortController().signal })).text);
  return { session, reads, writes, files, rows, call, put };
}

test('SSH mount: list uses metadata, plain Markdown and MDC edits use URI targets', async t => {
  const { put, rows, reads, writes, call } = mount(t);
  put('AGENTS.md', '\ufeffone\r\n');
  const list = await call({ action: 'list' });
  assert.deepEqual(list.files, [{ path: 'AGENTS.md' }]);
  assert.equal(list.readonly, false);
  assert.deepEqual(reads, []);
  const doc = await call({ ...read('AGENTS.md'), workspace: list.workspace, cwd: '/ignored' });
  assert.equal(doc.text, 'one\n');
  assert.deepEqual(reads, [root + '/AGENTS.md']);
  const updated = await call(save(doc, 'two\n'));
  assert.notEqual(doc.version, updated.version);
  assert.deepEqual(await call(read('AGENTS.md')), updated);
  assert.equal(rows.get(root + '/AGENTS.md').bytes.toString(), '\ufefftwo\r\n');
  const empty = await call(read(mdc));
  assert.equal(empty.version, null);
  assert.ok(!rows.has(root + '/.cursor'));
  const created = await call(save(empty, 'raw'));
  assert.deepEqual(await call(read(mdc)), created);
  assert.deepEqual((await call({ action: 'list' })).files, [{ path: 'AGENTS.md' }, { path: mdc }]);
  assert.deepEqual(writes, [root + '/AGENTS.md', root + '/' + mdc]);
});

test('SSH mount: equal-size external edits, read-only mode and another host cannot overwrite', async t => {
  const { session, call, writes, put } = mount(t);
  put('CLAUDE.md', 'aaa');
  const doc = await call(read('CLAUDE.md'));
  assert.equal(doc.text, 'aaa');
  put('CLAUDE.md', 'bbb');
  assert.equal((await call(save(doc, 'ccc'))).error, 'conflict');
  session.mode = 'read-only';
  assert.equal((await call({ action: 'list' })).readonly, true);
  assert.equal((await call(save(doc, 'ccc'))).error, 'readonly');
  session.mode = 'workspace-write';
  session.policyRoot = 'ssh://demo/other';
  assert.equal((await call(save(doc, 'ccc'))).error, 'readonly');
  session.policyRoot = undefined;
  session.root = 'ssh://other/project';
  assert.equal((await call(save(doc, 'ccc'))).error, 'workspace');
  assert.deepEqual(writes, []);
});

test('SSH mount: linked parents, invalid paths and wrongly routed local targets never expose content', async t => {
  const { call, files, put, reads, writes } = mount(t);
  put('.cursor', '', 'symlink'); put(mdc, 'blocked');
  put('AGENTS.md', 'blocked', 'symlink');
  assert.equal((await call(read(mdc))).error, 'unsafe');
  assert.equal((await call(read('AGENTS.md'))).error, 'unsafe');
  assert.equal((await call(read('../CLAUDE.md'))).error, 'path');
  files.processPath = () => 'C:\\other';
  assert.ok((await call({ action: 'list' })).error);
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
});

test('SSH mount: a canonical provider path and a trailing directory slash identify the same workspace', async t => {
  const { call, session, put, files } = mount(t);
  put('AGENTS.md', 'before');
  const doc = await call(read('AGENTS.md'));
  session.root = root + '/';
  session.policyRoot = root;
  files.processPath = file => file.displayPath.replace(/\/$/, '');
  const state = await call({ action: 'list' });
  assert.equal(state.workspace, doc.workspace);
  assert.equal(state.readonly, false);
  assert.equal((await call(save(doc, 'after'))).text, 'after');
});
