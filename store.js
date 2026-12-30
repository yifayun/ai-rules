import { constants } from 'node:fs';
import { link, lstat, mkdir, open, opendir, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createHash } from 'node:crypto';

export const names = ['AGENTS.md', 'agents.md', 'CLAUDE.md', 'claude.md', '.cursorrules'];
export const prefix = '.cursor/rules/';
export const filename = /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,99}\.mdc$/u;
export const reserved = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\./i;
export const limit = 65536;
export const digest = value => createHash('sha256').update(value).digest('hex');
export const fail = code => { throw Object.assign(new Error(code), { code }); };
export function errorCode(err) {
  return ['unsafe','path','workspace','conflict','encoding','large','remote','readonly','invalid','cancelled','dependency','uncertain'].includes(err?.code) ? err.code : 'io';
}

export function allowed(path) {
  if (typeof path !== 'string') return false;
  const file = path.slice(prefix.length);
  return names.includes(path) || (path.startsWith(prefix) && filename.test(file) && !reserved.test(file));
}

async function base(root) {
  if (!isAbsolute(root) || /^[/\\]{2}/.test(root) || /^[a-z][a-z\d+.-]*:\/\//i.test(root)) fail('workspace');
  const actual = await realpath(root);
  if (relative(resolve(root), actual)) fail('unsafe');
  return actual;
}

async function cursorDir(root, create) {
  let dir = root;
  for (const part of ['.cursor', 'rules']) {
    dir = join(dir, part);
    if (create) {
      try { await mkdir(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    const st = await lstat(dir);
    if (!st.isDirectory() || st.isSymbolicLink() || relative(dir, await realpath(dir))) fail('unsafe');
  }
  return dir;
}

export function decode(bytes) {
  if (bytes.length > limit) fail('large');
  if (bytes.includes(0)) fail('encoding');
  let raw;
  try { raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { fail('encoding'); }
  return { version: digest(bytes), text: raw.replaceAll('\r\n', '\n'), crlf: raw.includes('\r\n'), bom: bytes.subarray(0, 3).equals(Buffer.from('\ufeff')) };
}

async function inspect(root, path) {
  if (!allowed(path)) fail('path');
  const file = join(root, path);
  try {
    if (path.startsWith(prefix)) await cursorDir(root, false);
    const st = await lstat(file);
    if (!st.isFile() || st.nlink !== 1 || relative(file, await realpath(file))) fail('unsafe');
    if (st.size > limit) fail('large');
    return st;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

async function load(root, path) {
  const st = await inspect(root, path);
  if (!st) return { version: null, text: '' };
  const handle = await open(join(root, path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const check = await handle.stat();
    if (check.ino !== st.ino || check.dev !== st.dev || check.nlink !== 1 || !check.isFile()) fail('unsafe');
    const bytes = Buffer.alloc(limit + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    return { ...decode(bytes.subarray(0, total)), mode: st.mode & 0o777 };
  } finally { await handle.close(); }
}

async function candidates(root, warnings) {
  const cursor = [];
  try {
    const dir = await opendir(await cursorDir(root, false));
    let entries = 0;
    for await (const item of dir) {
      if (++entries > 1024 || cursor.length === 64) { warnings.push({ path: prefix, code: 'limit' }); break; }
      const path = prefix + item.name;
      if (allowed(path)) cursor.push(path);
      else if (item.name.endsWith('.mdc')) warnings.push({ path: prefix, code: 'path' });
    }
  } catch (e) {
    if (e.code !== 'ENOENT') warnings.push({ path: prefix, code: errorCode(e) });
  }
  return [...names, ...cursor.sort()];
}

async function list(root) {
  const warnings = [], files = [], ids = new Set();
  for (const path of await candidates(root, warnings)) {
    try {
      const st = await inspect(root, path);
      if (!st) continue;
      // Both case variants can address the same file on Windows.
      const id = `${st.dev}:${st.ino}`;
      if (ids.has(id)) continue;
      ids.add(id);
      files.push({ path });
    } catch (e) { warnings.push({ path, code: errorCode(e) }); }
  }
  return { workspace: digest(root), files, warnings };
}

export function encode(text, current) {
  if (typeof text !== 'string' || !text.isWellFormed()) fail('encoding');
  if (text.length > limit * 2) fail('large');
  const lf = text.replaceAll('\r\n', '\n');
  const bytes = Buffer.from((current.bom ? '\ufeff' : '') + (current.crlf ? lf.replaceAll('\n', '\r\n') : lf));
  return { bytes, updated: decode(bytes) };
}

// Exclusive sibling serializes plugin writers; re-check disk after staging, before publish.
async function save(root, request, current, stillCurrent) {
  const { path, text, version } = request;
  if (version !== current.version) fail('conflict');
  const { bytes, updated } = encode(text, current);
  if (!stillCurrent()) fail('workspace');
  if (path.startsWith(prefix)) await cursorDir(root, true);
  const dest = join(root, path), temp = dest + '.dsh-rules.tmp';
  if (dirname(temp) !== dirname(dest)) fail('unsafe');
  let handle;
  try { handle = await open(temp, 'wx', current.mode ?? 0o600); }
  catch (e) { if (e.code === 'EEXIST') fail('conflict'); throw e; }
  let published = false;
  try {
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    if ((await load(root, path)).version !== version) fail('conflict');
    if (!stillCurrent()) fail('workspace');
    if (version === null) {
      try { await link(temp, dest); } catch (e) { if (e.code === 'EEXIST') fail('conflict'); throw e; }
    } else {
      await rename(temp, dest);
      published = true;
    }
    return updated;
  } finally {
    if (!published) await unlink(temp);
  }
}

export async function operate(directory, request, stillCurrent = () => true) {
  const { action, path } = request;
  if (action === 'list') return list(await base(directory));
  if (action !== 'read' && action !== 'save') fail('invalid');
  const root = await base(directory), workspace = digest(root);
  if ((action === 'save' || request.workspace !== undefined) && request.workspace !== workspace) fail('workspace');
  const current = await load(root, path);
  const doc = action === 'save' ? await save(root, request, current, stillCurrent) : current;
  return { workspace, path, version: doc.version, text: doc.text };
}
