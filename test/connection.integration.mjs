// Opt-in integration with a local DSH installation, not a running profile or network listener.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import * as rules from '../index.js';
import { mountClient, project } from './fixture.js';

const requireDSH = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
const load = specifier => import(pathToFileURL(requireDSH.resolve('@deepseek-ai/' + specifier)));
const { Context } = await load('cordis');
const connection = await load('dsh-client-connection');
const { installConnection } = await load('dsh-client-connection/client');
const { default: sessionData } = await load('dsh-session-data-persisted');
const { Session } = await load('dsh-session-store');

test('DSH Connection routes file operations without changing the in-memory Session log', { timeout: 20000 }, async t => {
  const root = await project(t);
  const file = join(root, 'AGENTS.md');
  await writeFile(file, 'version one');
  await mkdir(join(root, 'CLAUDE.md'));
  const host = new Context(), client = new Context();
  const routes = new Map();
  // Capture only the outer HTTP transport. DSH's real Connection handles both RPC envelopes.
  host.provide('webServer', {
    register(route) {
      assert.ok(!routes.has(route.path));
      routes.set(route.path, route);
      return () => routes.delete(route.path);
    },
  });
  const dataMount = host.plugin(sessionData);
  const connectionMount = host.plugin(connection);
  let data, plugin;
  try {
    await new Promise(resolve => setImmediate(resolve));
    data = await host.sessionData.create('panel-session', { cwd: root });
    const session = Session.fromData(data, { mode: 'create' });
    session.append('user/message', { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'existing message' }] }, { surfaceOp: 'append' });
    const before = session.snapshotEvents();
    assert.ok(before.length > 0);
    const agent = { id: session.id, session, lifetimeSignal: new AbortController().signal };
    host.provide('sessionController', { async resolveAgent(id) { assert.equal(id, session.id); return { agent }; } });
    host.provide('sessions', { get: id => id === session.id ? session : undefined });
    host.provide('workingDirectory', { get: () => root, host: () => undefined });
    host.provide('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write', workspaceRoot: root }) });
    plugin = host.plugin(rules);
    await new Promise(resolve => setImmediate(resolve));
    const channel = [...routes.keys()].find(key => key !== '/api');
    assert.ok(channel, 'expected a private Connection channel without mounting Commands');
    const route = routes.get(channel);
    assert.equal(route.auth, 'required');
    const paths = [];
    let peer = host.connection.browserPeer;
    installConnection(client, { transport: { async fetch(input, init) {
      const url = '/' + input;
      paths.push(url);
      assert.equal(url, channel + '/files');
      assert.equal(init.method, 'POST');
      const req = Object.assign(Readable.from([Buffer.from(init.body)]), { method: init.method, url, headers: init.headers });
      const chunks = [];
      const res = new Writable({ write(chunk, _encoding, next) { chunks.push(chunk); next(); } });
      let status, headers;
      res.writeHead = (code, values) => { status = code; headers = values; };
      await route.handler(req, res, peer);
      return new Response(Buffer.concat(chunks), { status, headers });
    } } });
    const { entry } = await mountClient(t, (...args) => client.connection.rpc.call(...args));
    const { request } = entry.inject(session.id);
    const run = body => request(body, new AbortController().signal);
    const { workspace, files } = await run({ action: 'list' });
    assert.equal(files[0]?.path, 'AGENTS.md');
    const read = path => run({ action: 'read', workspace, path });
    const first = await read('AGENTS.md');
    assert.equal(first.text, 'version one');
    const saved = await run({ ...first, action: 'save', text: 'version two' });
    assert.equal(await readFile(file, 'utf8'), 'version two');
    assert.deepEqual(await read('AGENTS.md'), saved);
    await assert.rejects(read('CLAUDE.md'), { code: 'unsafe' });
    await assert.rejects(run({ ...first, action: 'save', text: 'stale draft' }), { code: 'conflict' });
    peer = { principal: { kind: 'guest' }, signal: new AbortController().signal };
    await assert.rejects(read('AGENTS.md'), { code: 'forbidden' });
    assert.equal(paths.length, 7);
    assert.equal(session.seq, before.length);
    assert.deepEqual(session.snapshotEvents(), before);
    await plugin.dispose();
    plugin = undefined;
    assert.equal(routes.has(channel), false, 'channel must be released on plugin unload');
    console.log(`7 file requests, Session events ${before.length} -> ${session.seq}, channel released`);
  } finally {
    await plugin?.dispose();
    await data?.close();
    await connectionMount.dispose();
    await dataMount.dispose();
    await client.fiber.dispose();
    await host.fiber.dispose();
  }
});
