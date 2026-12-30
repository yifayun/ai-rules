import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { client, mountClient } from './fixture.js';
const read = name => readFile(new URL('../' + name, import.meta.url), 'utf8');

test('ai-rules ships a consistent manifest, loader, patch, translations and dependencies', async () => {
  const pkg = JSON.parse(await read('package.json'));
  assert.equal(pkg.name, 'ai-rules');
  assert.equal(pkg.author, 'yifayun');
  assert.equal(pkg.repository.url, 'git+https://github.com/yifayun/ai-rules.git');
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.3');
  assert.equal(pkg.dsh.client.platform, 'web');
  const patch = await read(pkg.dsh.bundle.patch);
  assert.match(patch, /name: ['"]?ai-rules['"]?\s*$/m);
  assert.match(pkg.dependencies?.zod ?? '', /^\^4\./);
  for (const path of ['index.js','store.js','remote.js','client.js','cordis.patch.yml','icon.svg','README.md','locale/en.json','locale/zh.json']) {
    assert.ok(pkg.files.includes(path));
  }
  for (const path of pkg.files) {
    assert.ok((await stat(new URL('../' + path, import.meta.url))).isFile());
  }
  for (const locale of ['zh', 'en']) {
    const {meta} = JSON.parse(await read(pkg.exports['./locale/*.json'].replace('*',locale)));
    assert.equal(meta.title, pkg.name);
    assert.ok(meta.description);
  }
  const icon = await read(pkg.exports['./icon']);
  assert.match(icon, /viewBox="0 0 36 36"/);
  assert.doesNotMatch(icon, /<script|<foreignObject|<image/);
  assert.ok(Buffer.byteLength(icon) < 262144);
  const client = await read(pkg.exports['./client']);
  assert.match(client, /id: 'ai-rules'/);
  assert.doesNotMatch(client, /require\(['"]@deepseek|innerHTML|dangerouslySetInnerHTML/);
});

test('the panel waits for the command namespace, not just the remote gateway', async () => {
  const plugin = await client();
  const ready = new Set(['slots', 'locale', 'remote']);
  assert.deepEqual(Array.from(plugin.inject).filter(name => !ready.has(name)), ['remote.commands']);
  assert.ok(plugin.inject.includes('remote'));
});

test('one named Rules entry mounts beside submit even without a footer dock', async t => {
  const { entry, render } = await mountClient(t);
  assert.equal(entry.name, 'conversation.input.right');
  assert.equal(entry.label(), '项目规则');
  assert.equal(typeof render, 'function');
});

test('hot replacement can register the Rules button again in the same locale service', async t => {
  const messages = {};
  const first = await mountClient(t, undefined, messages);
  first.dispose();
  const next = await mountClient(t, undefined, messages);
  assert.equal(next.entry.label(), '项目规则');
  next.dispose();
  assert.deepEqual(messages, {});
});

test('panel distinguishes missing commands, rejected calls, invalid replies and uncertain saves', async t => {
  let reply;
  let calls = 0;
  const { entry } = await mountClient(t, async () => { calls++; return reply; });
  assert.equal(typeof entry.inject, 'function', 'panel needs a session-bound request action');
  const { request } = entry.inject('session-a');
  const list = () => request({ action: 'list' }, new AbortController().signal);
  reply = { ok: true, value: undefined };
  await assert.rejects(list, { code: 'unavailable' });
  reply = { ok: false, error: { code: 'connection/closed' } };
  await assert.rejects(list, { code: 'transport' });
  reply = { ok: true, value: { result: { kind: 'success', text: 'not JSON' } } };
  await assert.rejects(list, { code: 'response' });
  reply = { ok: true, value: { result: { kind: 'error', text: '{"workspace":"x","files":[]}' } } };
  await assert.rejects(list, { code: 'response' });
  reply = { ok: false, error: { code: 'connection/closed' } };
  await assert.rejects(request({ action: 'save', path: 'AGENTS.md', text: 'draft' }, new AbortController().signal), { code: 'uncertain' });
  assert.equal(calls, 5, 'never replay an uncertain write');
});

test('panel rejects incomplete list details before rendering and invalid save confirmations', async t => {
  let result;
  const { entry } = await mountClient(t, async () => ({ ok: true, value: { result } }));
  const { request } = entry.inject('session-c');
  const call = (data, value) => {
    result = { kind: 'success', text: JSON.stringify(value) };
    return request(data, new AbortController().signal);
  };
  const list = { workspace: 'a', readonly: false, files: [] };
  const populated = { ...list, files: [{ path: 'AGENTS.md' }] };
  assert.equal((await call({ action: 'list' }, populated)).files[0].path, 'AGENTS.md');
  for (const patch of [{ warnings: {} }, { warnings: [null] }, { files: [null] },
    { files: [{ path: '' }] }, { files: [{ path: 5 }] }, { workspace: [] }]) {
    await assert.rejects(call({ action: 'list' }, { ...list, ...patch }), { code: 'response' });
  }
  const save = { action: 'save', path: 'AGENTS.md', workspace: 'a', text: '一\r\n二' };
  const receipt = { ...save, text: '一\n二', version: 'v2' };
  assert.equal((await call(save, receipt)).text, '一\n二');
  await assert.rejects(call(save, { ...receipt, version: '' }), { code: 'uncertain' });
});
