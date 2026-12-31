import { allowed, errorCode, fail, limit, operate } from './store.js';
import { remoteOperate } from './remote.js';

export const inject = ['connection', 'webServer', 'sessionController', 'sessions', 'workingDirectory', 'sandboxPolicy'];

// Normalize only trailing separators below the SSH root. Host aliases and filenames are case sensitive.
function directoryPath(value) {
  return typeof value === 'string' && /^ssh:\/\/[^/]+\/[^/]/.test(value) ? value.replace(/\/+$/, '') : value;
}

function failure(code) {
  return { ok: false, error: { code: `rules/${code}`, message: 'Rule file request failed.', details: {} } };
}

function parseRequest(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail('invalid');
  const { action, path, workspace, version, text } = data;
  if (action === 'list') return { action };
  if (action !== 'read' && action !== 'save') fail('invalid');
  if (!allowed(path)) fail('path');
  if ((action === 'save' || workspace !== undefined) && (typeof workspace !== 'string' || !workspace)) fail('workspace');
  if (action === 'read') return { action, path, workspace };
  if (typeof text !== 'string' || !(version === null || (typeof version === 'string' && version))) fail('invalid');
  if (text.length > limit * 2) fail('large');
  return { action, path, workspace, version, text };
}

export function apply(ctx) {
  const pending = new Set();
  const lifetime = new AbortController();
  ctx.on('dispose', async () => {
    lifetime.abort();
    await Promise.allSettled([...pending]);
  });

  // An SSH workspace is a directory on the session filesystem, not an execution host handle.
  function project(session) {
    if (!session) fail('workspace');
    const directory = ctx.workingDirectory.host(session);
    const selection = ctx.get?.('toolExecHosts')?.selectionOf(session);
    if (directory && selection && (directory.id !== selection.host || directory.cwd !== selection.cwd)) fail('workspace');
    if (directory || selection) {
      const host = directory ? directory.id : selection.host;
      const cwd = directory ? directory.cwd : selection.cwd;
      const execHosts = ctx.get?.('execHosts');
      if (!host || !cwd || !execHosts) fail('remote');
      try {
        const handle = execHosts.handle(host);
        execHosts.get(handle);
        return { host, cwd, execHosts, handle };
      } catch { fail('remote'); }
    }
    const cwd = directoryPath(ctx.workingDirectory.get(session));
    if (typeof cwd !== 'string' || !cwd) fail('workspace');
    if (!cwd.startsWith('ssh://')) return { cwd };
    const files = ctx.get?.('fs');
    if (!files) fail('remote');
    return { cwd, files };
  }

  async function perform(session, request, signal) {
    if (signal.aborted) fail('cancelled');
    if (ctx.sessions.get(session.id) !== session) fail('workspace');
    const target = project(session);
    const { mode, sessionId } = ctx.sandboxPolicy.resolve({ session });
    const current = () => {
      if (signal.aborted) return false;
      try {
        if (ctx.sessions.get(session.id) !== session) return false;
        const next = project(session);
        return target.host === next.host && target.cwd === next.cwd;
      } catch { return false; }
    };
    const writable = () => {
      if (mode !== 'workspace-write' && mode !== 'danger-full-access') return false;
      const policy = ctx.sandboxPolicy.resolve({ session });
      return policy.mode === mode && (!!target.host || directoryPath(policy.workspaceRoot) === target.cwd);
    };
    if (request.action === 'save' && !writable()) fail('readonly');
    let result;
    if (target.host || target.files) {
      const sandbox = { mode, workspaceRoot: target.cwd, sessionId };
      result = await remoteOperate({ ...target, sandbox, current, writable }, request, signal);
    } else {
      result = await operate(target.cwd, request, () => current() && writable());
      if (request.action === 'list') result.readonly = !writable();
    }
    if (!current()) fail(request.action === 'save' ? 'uncertain' : signal.aborted ? 'cancelled' : 'workspace');
    return result;
  }

  async function dispatch(payload, signal) {
    if (signal.aborted) return failure('cancelled');
    const { sessionId, request } = payload ?? {};
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 512 ||
        /[\x00-\x1f/\\]/.test(sessionId) || sessionId === '.' || sessionId === '..') return failure('invalid');
    const data = parseRequest(request);
    // Use DSH's ordinary-session resolver, including its cold-resume and subagent ownership checks.
    const resolved = await ctx.sessionController.resolveAgent(sessionId);
    if (signal.aborted) return failure('cancelled');
    const agent = resolved?.agent;
    if (resolved?.error || agent?.id !== sessionId || agent.session?.id !== sessionId) return failure('session');
    const active = agent.lifetimeSignal ? AbortSignal.any([signal, agent.lifetimeSignal]) : signal;
    return { ok: true, value: await perform(agent.session, data, active) };
  }

  // Connection owns authentication and route teardown. Private channels must check
  // the caller before looking up a session: they do not pass through the Remote gateway.
  ctx.connection.rpc.handle('/ai-rules', async (endpoint, payload, signal, peer) => {
    if (peer?.principal?.kind !== 'owner' || !peer.signal) return failure('forbidden');
    if (endpoint !== 'files') return failure('invalid');
    if (lifetime.signal.aborted) return failure('cancelled');
    const active = AbortSignal.any([signal, peer.signal, lifetime.signal]);
    const task = Promise.resolve().then(() => dispatch(payload, active));
    pending.add(task);
    try {
      return await task;
    } catch (error) {
      return failure(errorCode(error));
    } finally {
      pending.delete(task);
    }
  });
}
