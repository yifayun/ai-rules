// Opt in with a DSH installation. No profile, provider configuration, listener or SSH connection.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { apply } from '../index.js';
import { project } from './fixture.js';

const requireDSH = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
const load = specifier => import(pathToFileURL(requireDSH.resolve(specifier)));
const { Context } = await load('@deepseek-ai/cordis');
const { default: registry } = await load('@deepseek-ai/dsh-exec-host');
const daemon = requireDSH.resolve('@deepseek-ai/dsh-exec-host/daemon.js');
const cleanup = [];
const ctx = new Context();
const mount = ctx.plugin(registry, {});
const signal = AbortSignal.timeout(20000);
try {
  await new Promise(resolve => setImmediate(resolve));
  const root = await project({ after: fn => cleanup.push(fn) });
  const hosts = ctx.execHosts;
  const handle = hosts.handle('rules-stdio');
  const unregister = hosts.register({ handle, displayName: 'Rules isolated stdio' }, {
    async open() {
      const child = spawn(process.execPath, [daemon, 'serve', '--stdio'], {
        cwd: root, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, timeout: 25000,
        env: { ELECTRON_RUN_AS_NODE: '1', HOME: root, USERPROFILE: root, SystemRoot: process.env.SystemRoot },
      });
      child.stderr.resume();
      const ended = new Promise(resolve => {
        child.on('error', error => resolve(error));
        child.once('close', code => resolve(new Error(`daemon exit ${code}`)));
      });
      return { input: child.stdout, output: child.stdin, security: { kind: 'authenticated-transport' },
        ended, close: () => child.stdin.end() };
    },
  });
  cleanup.push(unregister);
  const caps = await hosts.capabilities(handle, { signal });
  assert.equal(caps.cwd, root);
  console.log('DSH daemon handshake:', caps.platform, process.versions.node);
  const session = {}, agent = { session }, hooks = {};
  let command;
  // Only the outer session and UI are fixtures; all I/O uses DSH's shipped registry and daemon.
  apply({
    get: key => key === 'execHosts' ? hosts : undefined,
    commands: { register(def) { command = def; } },
    workingDirectory: { host: () => ({ id: handle, cwd: root }) },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: root }) },
    on(name, fn) { hooks[name] = fn; },
  });
  cleanup.push(hooks.dispose);
  const call = async data => {
    const reply = await command.handler({ agent, signal, rawInput: JSON.stringify(data) });
    const result = JSON.parse(reply.text);
    assert.equal(reply.kind, 'success', `${data.action}: ${result.error}`);
    return result;
  };
  const path = 'AGENTS.md', file = join(root, path);
  await writeFile(file, '\ufefforiginal\r\n', { flag: 'wx' });
  const list = await call({ action: 'list' });
  assert.deepEqual(list.warnings, []);
  assert.deepEqual(list.files, [{ path }]);
  assert.equal(list.readonly, false);
  const read = name => call({ action: 'read', path: name, workspace: list.workspace });
  let doc = await read(path);
  assert.equal(doc.text, 'original\n');
  console.log('list and open: OK');
  for (const value of ['第一版', '第二版']) {
    doc = await call({ ...doc, action: 'save', text: value + '\n' });
    assert.deepEqual(doc, await read(path));
    assert.equal(await readFile(file, 'utf8'), '\ufeff' + value + '\r\n');
    console.log(`${value}: guarded write, disk, reload: OK`);
  }
  const mdc = await read('.cursor/rules/check.mdc');
  assert.equal(mdc.version, null);
  const created = await call({ ...mdc, action: 'save', text: '---\nunparsed: true\n' });
  assert.deepEqual(created, await read(mdc.path));
  assert.ok((await call({ action: 'list' })).files.some(f => f.path === mdc.path));
  console.log('mkdir, createIfAbsent, list and open MDC: OK');
} finally {
  try {
    while (cleanup.length > 1) await cleanup.pop()();
  } finally {
    try { await mount.dispose(); } finally { await cleanup.pop()?.(); }
  }
}
