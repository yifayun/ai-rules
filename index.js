import { errorCode, fail, operate } from './store.js';
import { remoteOperate } from './remote.js';

export const inject = ['commands', 'workingDirectory', 'sandboxPolicy'];

// Normalize only trailing separators below the SSH root. Host aliases and filenames are case sensitive.
function directoryPath(value) {
  return typeof value === 'string' && /^ssh:\/\/[^/]+\/[^/]/.test(value) ? value.replace(/\/+$/, '') : value;
}

function argument(rawInput = '') {
  if (!rawInput.trim()) return { action: 'list' };
  let request;
  try { request = JSON.parse(rawInput); } catch { fail('invalid'); }
  if (!['list', 'read', 'save'].includes(request?.action)) fail('invalid');
  return request;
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
    const target = project(session);
    const { mode, sessionId } = ctx.sandboxPolicy.resolve({ session });
    const current = () => {
      if (signal.aborted) return false;
      try {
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

  ctx.commands.register({
    name: 'ai-rules', description: 'List rule files in this workspace. Open Rules to edit a file.',
    recordInput: false,
    async handler({ agent, rawInput, signal }) {
      const active = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
      const task = Promise.resolve().then(() => perform(agent?.session, argument(rawInput), active));
      pending.add(task);
      try {
        return { kind: 'success', text: JSON.stringify(await task) };
      } catch (error) {
        return { kind: 'error', text: JSON.stringify({ error: errorCode(error) }) };
      } finally {
        pending.delete(task);
      }
    },
  });
}
