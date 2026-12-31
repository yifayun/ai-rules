import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { apply } from '../index.js';

export function mountHost(t, session, services = {}) {
  const hooks = {}, registrations = [], lookups = [];
  const account = new AbortController(), lifetime = new AbortController();
  const owner = { principal: { kind: 'owner' }, signal: account.signal };
  session.id ??= 'panel-session';
  const agent = { id: session.id, session, lifetimeSignal: lifetime.signal };
  let channel, handle;
  const ctx = {
    connection: { rpc: { handle(route, handler) { channel = route; handle = handler; } } },
    sessionController: { async resolveAgent(id) {
      lookups.push(id);
      return id === session.id ? { agent } : { error: { code: 'session/not-found' } };
    } },
    sessions: { get: id => id === session.id ? session : undefined },
    commands: { register(def) { registrations.push(def.name); } },
    tools: { register(def) { registrations.push(def.name); } },
    systemPrompt: { context(def) { registrations.push(def.name); } },
    on(name, fn) { hooks[name] = fn; },
    ...services,
  };
  apply(ctx);
  t.after(hooks.dispose);
  const invoke = (payload, { endpoint = 'files', signal = new AbortController().signal, peer = owner } = {}) =>
    handle(endpoint, structuredClone(payload), signal, peer);
  const rpc = async (route, endpoint, payload, signal) => {
    assert.equal(route, channel);
    assert.equal(endpoint, 'files');
    assert.equal(payload.sessionId, session.id);
    return invoke(payload, { endpoint, signal });
  };
  const call = async (request, opts) => {
    const reply = await invoke({ sessionId: session.id, request }, opts);
    if (reply.ok) return reply.value;
    assert.match(reply.error.code, /^rules\//);
    return { error: reply.error.code.slice(6) };
  };
  return { ctx, session, hooks, registrations, lookups, owner, account, lifetime, channel, invoke, call, rpc, dispose: hooks.dispose };
}

export async function client(react = {}) {
  let bundle;
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
  runInNewContext(source, { AbortController, window: { __ModuleLoader__: { load(def) { bundle = def; } } } });
  return bundle.factory(name => { assert.equal(name, 'react'); return react; });
}

export async function mountClient(t, call, messages = {}, react) {
  const plugin = await client(react);
  const entries = [];
  const cleanup = [];
  const dispose = () => { while (cleanup.length) cleanup.pop()(); };
  t.after(dispose);
  plugin.apply({
    connection: { rpc: { call } },
    effect(setup) { cleanup.push(setup()); },
    slots: {
      inject(slot, mount) { if (slot === 'conversation.input.right') mount(); },
      register(entry, render) { entries.push({ entry, render }); },
    },
    locale: {
      getSnapshot: () => 'zh',
      register(ns, lang, labels) {
        const key = ns + ':' + lang;
        if (Object.hasOwn(messages, key)) throw new Error('duplicate locale: ' + key);
        messages[key] = labels;
        return () => { delete messages[key]; };
      },
      bind(ns) { return key => messages[ns + ':zh'][key]; },
    },
  });
  assert.equal(entries.length, 1);
  return { ...entries[0], dispose };
}

// Exercise the component's handlers in Node. No browser layout or React scheduling is simulated.
export async function panel(t, call) {
  const hooks = [], nodes = [];
  let cursor, notify, opened = false;
  const dialog = {
    showModal() { opened = true; }, close() { opened = false; },
    ownerDocument: { defaultView: { confirm: () => false } },
  };
  const react = {
    Fragment: Symbol('fragment'),
    createElement(type, props, ...children) {
      const node = { type, props: props ?? {}, children };
      if (type === 'dialog') props.ref.current = dialog;
      nodes.push(node);
      return node;
    },
    useRef(value) { return hooks[cursor++] ??= { current: value }; },
    useState(value) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = value;
      return [hooks[index], next => { hooks[index] = next; notify?.(); }];
    },
    useEffect(setup) { if (!(cursor++ in hooks)) { hooks[cursor - 1] = true; t.after(setup()); } },
    useSyncExternalStore: (_, snapshot) => snapshot(),
  };
  const { entry, render } = await mountClient(t, call, {}, react);
  const sessionId = 'panel-session';
  const component = render({ sessionId, ...entry.inject(sessionId), useDocumentPortal: () => 'portal' });
  function draw() {
    cursor = nodes.length = 0;
    component.type(component.props);
  }
  function text(node) {
    return typeof node === 'string' ? node : node?.children?.map(text).join('') ?? '';
  }
  const find = (type, label = '') => nodes.find(n => n.type === type && text(n).startsWith(label));
  async function settle() {
    draw();
    while (find('progress')) {
      await new Promise(resolve => { notify = resolve; });
      notify = undefined;
      draw();
    }
  }
  draw();
  return {
    find, get opened() { return opened; },
    get content() { return text(find('dialog')); },
    async click(label) {
      const button = find('button', label);
      assert.ok(button && !button.props.disabled, `expected enabled ${label}`);
      button.props.onClick();
      await settle();
    },
    async shortcut(key, modifier) {
      let prevented = false;
      find('dialog').props.onKeyDown({ [modifier]: true, key, stopPropagation() {}, preventDefault() { prevented = true; } });
      assert.ok(prevented);
      await settle();
    },
    name(value) {
      find('input').props.onChange({ target: { value } });
      draw();
    },
    get draft() { return find('textarea')?.props.value; },
    get error() { return text(nodes.find(n => n.props.role === 'alert')); },
    get status() { return text(nodes.find(n => n.props.role === 'status')); },
    edit(value) {
      const editor = find('textarea');
      assert.ok(editor && !editor.props.readOnly);
      editor.props.onChange({ target: { value } });
      draw();
    },
  };
}

export async function project(t) {
  const parent = import.meta.dirname;
  const root = await mkdtemp(join(parent, 'case-'));
  t.after(async () => {
    assert.equal(dirname(root), parent);
    assert.ok(root.startsWith(join(parent, 'case-')));
    await rm(root, { recursive: true, maxRetries: 3 });
  });
  return root;
}
