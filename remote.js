import { allowed, decode, digest, encode, fail, filename, limit, names, prefix, reserved } from './store.js';

// execHosts serializes this function, so it cannot close over Host state. A mounted SSH
// directory uses the same operations in-process, on the session's URI-aware filesystem.
async function execute(args, env) {
  const { cwd, action, path, names, prefix, filename, reserved, limit, mounted } = args;
  const { files, signal, sandbox, path: paths } = env;
  const fs = env.fs?.promises ?? env.fs;
  const child = (dir, name) => mounted ? dir.replace(/\/$/, '') + '/' + name : paths.join(dir, name);
  const validName = file => filename.test(file) && !reserved.test(file);
  const reject = code => { throw Object.assign(new Error(code), { code }); };
  function codeOf(e) {
    if (e?.code === 'uncertain') return 'uncertain';
    if (signal.aborted) return 'cancelled';
    if (e?.code === 'FS_TOO_LARGE') return 'large';
    if (['FS_NOT_REGULAR_FILE', 'FS_NOT_DIRECTORY'].includes(e?.code)) return 'unsafe';
    if (['FS_STALE_VERSION', 'FS_NOT_OBSERVED', 'FS_ALREADY_EXISTS', 'EEXIST'].includes(e?.code)) return 'conflict';
    if (['EACCES', 'EPERM', 'EROFS', 'FS_PERMISSION_DENIED', 'FS_SANDBOX_DENIED', 'FS_OUTSIDE_WORKSPACE', 'SANDBOX_DENIED'].includes(e?.code)) return 'readonly';
    return ['unsafe', 'workspace', 'path', 'large', 'conflict', 'readonly', 'remote'].includes(e?.code) ? e.code : 'io';
  }
  async function canWrite(absolute) {
    if (!['workspace-write', 'danger-full-access'].includes(sandbox.mode)) return false;
    try { return await sandbox.canWrite(absolute) === true; }
    catch { signal.throwIfAborted(); return false; }
  }
  async function authorize(absolute) {
    if (!await canWrite(absolute)) reject('readonly');
    const permission = await env.origin.authorize();
    if (permission !== 'ok') reject(permission === 'readonly' ? 'readonly' : 'workspace');
    signal.throwIfAborted();
  }

  let root;
  async function resolve(absolute) {
    const target = await files.resolve(absolute, { signal });
    const actual = files.processPath(target);
    if (mounted) {
      if (actual !== absolute || (root && !files.contains(root, target))) reject('unsafe');
    } else if (paths.relative(absolute, actual)) reject('unsafe');
    return target;
  }
  async function checkRoot() {
    root = await resolve(cwd);
    const info = await files.lstat(cwd, {}, signal);
    if (!info) reject('workspace');
    if (info.type !== 'directory') reject('unsafe');
  }
  async function directory(create = false) {
    let dir = cwd;
    for (const part of ['.cursor', 'rules']) {
      dir = child(dir, part);
      let info = await files.lstat(dir, {}, signal);
      // The mounted provider creates missing parents inside its guarded writeBytes.
      if (!info && create && !mounted) {
        await authorize(dir);
        await checkRoot();
        await resolve(paths.dirname(dir));
        try { await fs.mkdir(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        info = await files.lstat(dir, {}, signal);
        if (!info) reject('unsafe');
      }
      if (!info) return;
      if (info.type !== 'directory') reject('unsafe');
      await resolve(dir);
    }
    return resolve(dir);
  }
  async function inspect(absolute, metadataOnly = false) {
    signal.throwIfAborted();
    const info = await files.lstat(absolute, {}, signal);
    if (!info) return;
    if (info.type !== 'file') reject('unsafe');
    if (info.size > limit) reject('large');
    let id = absolute;
    if (!mounted) {
      const st = await fs.lstat(absolute);
      if (!st.isFile() || st.nlink !== 1) reject('unsafe');
      if (st.size > limit) reject('large');
      id = `${st.dev}:${st.ino}`;
    }
    if (metadataOnly) return { id };
    const target = await resolve(absolute);
    const current = await files.stat(target, signal);
    if (current?.type !== 'file' || !current.version) reject('conflict');
    if (current.size > limit) reject('large');
    return { target, version: current.version, id, size: current.size };
  }
  async function read(absolute) {
    if (path.startsWith(prefix) && !await directory()) return null;
    const current = await inspect(absolute);
    if (!current) return null;
    // The SSH provider's range operation addresses the remote file only and bounds the actual transfer.
    const bytes = mounted
      ? await files.readByteRange(current.target, { offset: 0, length: limit + 1 }, signal)
      : await files.readBytes(current.target, signal, limit);
    if (bytes.byteLength > limit) reject('large');
    const after = await inspect(absolute);
    if (!after || after.version !== current.version || after.id !== current.id ||
        (current.size !== undefined && current.size !== bytes.byteLength)) reject('conflict');
    return { path, bytes, version: current.version };
  }
  async function save(absolute) {
    const { version, bytes } = args;
    if (bytes.byteLength > limit) reject('large');
    if (!await canWrite(absolute)) reject('readonly');
    if (path.startsWith(prefix)) await directory(version === null);
    const existing = await inspect(absolute);
    if ((existing?.version ?? null) !== version) reject('conflict');
    const intent = version === null ? { kind: 'createIfAbsent' } : { kind: 'replaceIfVersion', version };
    await authorize(absolute);
    // Recheck both the parent chain and the file after the authorization round trip.
    await checkRoot();
    if (path.startsWith(prefix) && !await directory() && !(mounted && version === null)) reject('conflict');
    const checked = await inspect(absolute);
    if ((checked?.version ?? null) !== version || checked?.id !== existing?.id) reject('conflict');
    const target = checked?.target ?? await resolve(absolute);
    if (mounted) await authorize(absolute);
    signal.throwIfAborted();
    let outcome;
    try {
      outcome = await files.writeBytes(target, bytes, intent, signal, {
        mode: sandbox.mode, workspaceRoot: sandbox.workspaceRoot,
        ...(mounted ? { sessionId: sandbox.sessionId } : {}),
      });
    } catch (e) {
      const code = codeOf(e);
      reject(['conflict', 'readonly'].includes(code) ? code : 'uncertain');
    }
    if (outcome?.operation !== (version === null ? 'create' : 'update') ||
        (mounted && outcome.version?.startsWith('missing:'))) reject('uncertain');
    return { kind: 'save', path, version: outcome.version };
  }
  async function list() {
    const warnings = [], cursor = [], entries = [], ids = new Set();
    try {
      const dir = await directory();
      const children = dir ? await files.listDir(dir, signal) : [];
      let count = 0;
      for (const item of children) {
        if (++count > 1024 || cursor.length === 64) { warnings.push({ path: prefix, code: 'limit' }); break; }
        if (validName(item.name)) cursor.push(item);
        else if (item.name.endsWith('.mdc')) warnings.push({ path: prefix, code: 'path' });
      }
    } catch (e) { warnings.push({ path: prefix, code: codeOf(e) }); }
    const add = async name => {
      signal.throwIfAborted();
      try {
        const item = await inspect(child(cwd, name), true);
        if (item && !ids.has(item.id)) {
          ids.add(item.id);
          entries.push({ path: name });
        }
      } catch (e) { warnings.push({ path: name, code: codeOf(e) }); }
    };
    for (const name of names) await add(name);
    for (const item of cursor.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix + item.name;
      if (!mounted) await add(name);
      else if (item.type !== 'file') warnings.push({ path: name, code: 'unsafe' });
      else if (item.size > limit) warnings.push({ path: name, code: 'large' });
      else entries.push({ path: name });
    }
    signal.throwIfAborted();
    return { kind: 'list', files: entries, warnings, readonly: !await canWrite(cwd) };
  }
  try {
    if (cwd.includes('\0') || cwd.split(/[/\\]/).includes('..') || cwd !== sandbox.workspaceRoot) reject('workspace');
    if (mounted) {
      if (!/^ssh:\/\/[^/\\]+\//.test(cwd) || cwd.includes('\\') || cwd.indexOf('ssh://', 6) !== -1) reject('workspace');
    } else if (!paths.isAbsolute(cwd) || /^[/\\]{2}/.test(cwd)) reject('workspace');
    await checkRoot();
    if (action === 'list') return await list();
    if (!names.includes(path) && !(path.startsWith(prefix) && validName(path.slice(prefix.length)))) reject('path');
    const absolute = child(cwd, path);
    if (action === 'read') return { kind: 'read', file: await read(absolute) };
    if (action === 'save') return await save(absolute);
    reject('path');
  } catch (e) { return { kind: 'error', code: codeOf(e) }; }
}

const knownError = code => ['unsafe', 'workspace', 'path', 'large', 'conflict', 'cancelled', 'io', 'readonly', 'uncertain', 'remote'].includes(code);
const nonempty = value => typeof value === 'string' && value.length > 0 && value.length <= 4096;

function validResult(value, { action, path }) {
  if (value?.kind === 'error') return knownError(value.code);
  if (action === 'save') return value?.kind === 'save' && value.path === path && nonempty(value.version);
  if (action === 'read') return value?.kind === 'read' && (value.file === null ||
    (value.file?.path === path && nonempty(value.file.version) && value.file.bytes instanceof Uint8Array && value.file.bytes.byteLength <= limit));
  return value?.kind === 'list' && typeof value.readonly === 'boolean' && Array.isArray(value.files) &&
    value.files.length <= names.length + 64 && value.files.every(f => allowed(f?.path)) &&
    new Set(value.files.map(f => f.path)).size === value.files.length &&
    Array.isArray(value.warnings) && value.warnings.length <= 1100 && value.warnings.every(item =>
      (item?.path === prefix || allowed(item?.path)) && (knownError(item.code) || item.code === 'limit'));
}

async function resultSchema(check) {
  try { return (await import('zod')).z.custom(check); }
  catch { fail('dependency'); }
}

async function run(scope, params, signal) {
  const { execHosts, handle, files, cwd, sandbox, current, writable } = scope;
  const writing = params.action === 'save';
  const args = { ...params, cwd, mounted: !!files, names, prefix, filename, reserved, limit };
  const result = files ? undefined : await resultSchema(value => validResult(value, params));
  if (signal.aborted) fail('cancelled');
  if (!current()) fail('workspace');
  if (writing && !writable()) fail('readonly');
  const handlers = writing ? { authorize: () => !current() ? 'workspace' : writable() ? 'ok' : 'readonly' } : {};
  let reply;
  try {
    if (files) {
      reply = await execute(args, { files, signal, sandbox: { ...sandbox, canWrite: writable }, origin: handlers });
      if (!validResult(reply, params)) fail('remote');
    } else {
      const runner = execHosts.define(execute, { result, handlers });
      reply = await runner(handle, args, { signal, sandbox });
    }
  } catch { fail(writing ? 'uncertain' : signal.aborted ? 'cancelled' : 'remote'); }
  if (reply.kind === 'error') fail(reply.code);
  if (signal.aborted || !current()) fail(writing ? 'uncertain' : signal.aborted ? 'cancelled' : 'workspace');
  return reply;
}

export async function remoteOperate(scope, request, signal) {
  const { action, path } = request;
  const workspace = digest(JSON.stringify([scope.host, scope.cwd]));
  if ((action === 'save' || request.workspace !== undefined) && request.workspace !== workspace) fail('workspace');
  if (action === 'list') {
    const result = await run(scope, { action }, signal);
    const files = result.files.map(({ path }) => ({ path }));
    const warnings = result.warnings.map(({ path, code }) => ({ path, code }));
    return { workspace, files, warnings, readonly: result.readonly || !scope.writable() };
  }
  if (action !== 'read' && action !== 'save') fail('invalid');
  if (!allowed(path)) fail('path');
  if (action === 'save' && !scope.writable()) fail('readonly');
  const { file } = await run(scope, { action: 'read', path }, signal);
  const current = file ? decode(Buffer.from(file.bytes)) : { text: '' };
  // SFTP metadata can be identical for two same-length edits made within one second.
  const document = (doc, revision) => ({ workspace, path, text: doc.text,
    version: revision === null ? null : digest(JSON.stringify([workspace, path, revision, doc.version])),
  });
  const revision = file?.version ?? null;
  const opened = document(current, revision);
  if (action === 'read') return opened;
  if (request.version !== opened.version) fail('conflict');
  const { bytes, updated } = encode(request.text, current);
  const receipt = await run(scope, { action, path, version: revision, bytes: Uint8Array.from(bytes) }, signal);
  return document(updated, receipt.version);
}
