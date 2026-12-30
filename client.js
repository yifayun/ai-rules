window.__ModuleLoader__.load({
  id: 'ai-rules',
  factory(require) {
    const R = require('react');
    const h = R.createElement;
    const ns = 'ai-rules';
    const prefix = '.cursor/rules/';
    const zh = {
      open: '规则', title: '项目规则', close: '关闭', refresh: '刷新列表', back: '返回列表',
      openFile: '打开', empty: '当前目录没有可打开的规则文件', new: '新建文件',
      cursor: '新建 Cursor 规则', name: '规则名称', create: '打开或新建', example: '例如 frontend',
      editor: '规则原文', guide: '输入文件内容…', pending: '保存时创建文件',
      save: '保存', saved: '已保存', reload: '重新读取', dirty: '未保存', loading: '读取中…', saving: '保存中…',
      discard: '有未保存的修改。放弃草稿吗？', switched: '文件已保存到原项目。工作目录已切换，请重新选择文件',
      conflict: '文件已变更或正在保存。请先复制草稿，再重新读取并合并',
      missing: '文件已不存在，请刷新列表后再决定是否新建',
      workspace: '主机或目录已变更或不可用。请复制草稿，返回列表后刷新',
      remote: '无法访问远程目录。请检查工作区和连接，再刷新列表',
      dependency: '执行主机需要 Zod 4。请补齐插件依赖，再重新加载插件',
      readonly: '当前文件或工作区只读，无法保存', unsafe: '不支持链接或非常规文件，请检查路径',
      path: '请用字母、数字、中文、点、下划线或短横线命名，不含目录',
      encoding: '请使用不含空字符的 UTF-8 文本', large: '文件超过 64 KiB，请先精简',
      invalid: '请求格式不正确，请重新打开规则', limit: '文件较多，列表只显示前 64 个 MDC 文件，最多检查 1024 个目录项',
      io: '无法完成文件操作，请检查权限和文件状态', cancelled: '操作已取消，请检查文件',
      unavailable: '规则命令不可用。请确认插件已启用，再刷新页面',
      transport: '未收到回复。请检查会话连接和权限，再刷新列表',
      response: '无法读取规则列表或文件，请刷新页面后重试',
      uncertain: '无法确认是否已保存。请先复制草稿，再重新读取文件核对', skipped: '已跳过',
    };
    const en = {
      open: 'Rules', title: 'Project rules', close: 'Close', refresh: 'Refresh list', back: 'Back to files',
      openFile: 'Open', empty: 'No rule files to open in this directory', new: 'New file',
      cursor: 'New Cursor rule', name: 'Rule name', create: 'Open or create', example: 'e.g. frontend',
      editor: 'Rule text', guide: 'Enter file contents…', pending: 'Created on save',
      save: 'Save', saved: 'Saved', reload: 'Reload', dirty: 'Unsaved', loading: 'Loading…', saving: 'Saving…',
      discard: 'Discard unsaved changes?', switched: 'Saved to the previous project. Select a file in the new project.',
      conflict: 'The file changed or is being saved. Copy the draft, reload and merge.',
      missing: 'The file no longer exists. Refresh the list before creating it again.',
      workspace: 'The host or directory changed or is unavailable. Copy your draft, go back and refresh.',
      remote: 'Cannot access the remote directory. Check the workspace and connection, then refresh.',
      dependency: 'The execution host requires Zod 4. Install the plugin dependencies and reload it.',
      readonly: 'This file or workspace is read-only.', unsafe: 'Check the path. Links and special files are not supported.',
      path: 'Use letters, numbers, dots, underscores or hyphens, without directories.',
      encoding: 'Use UTF-8 text without null characters.', large: 'Reduce the file to 64 KiB or less.',
      invalid: 'Invalid request. Reopen Rules.', limit: 'Listing is limited to 64 MDC files and 1,024 directory entries.',
      io: 'File operation failed. Check permissions and file contents.', cancelled: 'Cancelled. Check the file.',
      unavailable: 'The rules command is unavailable. Check that the plugin is enabled and reload the page.',
      transport: 'No reply. Check the session connection and permissions, then refresh the list.',
      response: 'Could not read the list or file. Reload the page and try again.',
      uncertain: 'Could not confirm the save. Copy your draft, then reload the file to check.', skipped: 'Skipped',
    };
    const css = `
      .dshr-trigger,.dshr button{font:inherit;color:inherit;border:0;background:transparent;border-radius:8px;padding:6px 10px;cursor:pointer}
      button.dshr-trigger{display:inline-flex;flex:none;align-items:center;justify-content:center;gap:4px;white-space:nowrap;color:var(--dsw-alias-label-secondary);border:1px solid transparent;font-size:13px;font-weight:500;line-height:18px;padding:4px 8px;min-height:28px}
      .dshr-trigger svg,.dshr svg{display:block;color:inherit;flex:none}
      dialog.dshr{margin:auto;width:min(760px,calc(100vw - 24px));max-width:100%;max-height:calc(100dvh - 24px - var(--dsh-frame-top-clearance,0px));box-sizing:border-box;padding:20px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:16px;font-family:inherit;font-size:13px;line-height:1.5;white-space:normal;overflow:auto;text-align:start}
      .dshr::backdrop{background:color-mix(in srgb,var(--dsw-alias-label-primary) 24%,transparent)}
      .dshr *{box-sizing:border-box;min-width:0;overflow-wrap:anywhere}
      .dshr .line{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
      .dshr .grow{flex:1 1 100px}.dshr .title{font-size:17px;font-weight:500}.dshr .count{margin-inline-start:8px;color:var(--dsw-alias-label-secondary);font-weight:400;font-size:14px}
      .dshr .bar{height:3px;margin:6px 0 8px}.dshr progress{display:block;height:3px;width:100%;accent-color:var(--dsw-alias-brand-primary)}
      .dshr .muted,.dshr .row small{color:var(--dsw-alias-label-secondary);font-size:12px}
      .dshr .list{max-height:min(52dvh,480px);overflow:auto;overscroll-behavior:contain;background:var(--dsw-alias-bg-base);border-radius:12px}
      .dshr .row{display:flex;width:100%;align-items:center;gap:12px;padding:9px 14px;min-height:48px;border-radius:0;text-align:start;font-size:14px}
      .dshr .row+.row{border-top:1px solid var(--dsw-alias-border-l1)}
      .dshr .glyph{display:grid;place-items:center;flex:none;width:28px;height:28px;border-radius:8px;background:color-mix(in srgb,currentColor 5%,transparent)}
      .dshr .empty{padding:24px 12px;text-align:center;background:var(--dsw-alias-bg-base);border-radius:12px}
      .dshr .create{margin-top:16px}.dshr .action{border:1px solid var(--dsw-alias-border-l2)}
      .dshr summary{padding-block:10px;cursor:pointer;width:fit-content}.dshr .location{margin-bottom:6px;font-size:14px;font-weight:500}
      .dshr input,.dshr textarea{display:block;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-base);color:inherit;font:inherit;padding:8px 10px;user-select:text}
      .dshr textarea{width:100%;font:14px/1.6 ui-monospace,monospace;resize:vertical;height:clamp(160px,50dvh,520px);tab-size:2;white-space:pre-wrap;overflow:auto;overscroll-behavior:contain;padding:12px}
      .dshr .footer{margin-top:12px}.dshr .primary{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);padding-inline:18px;font-weight:500}
      .dshr button:disabled{opacity:.5;cursor:default}.dshr .notice{margin-bottom:10px}.dshr .error{color:var(--dsw-alias-state-error-primary)}.dshr .success{color:var(--dsw-alias-state-success-primary)}
      .dshr :focus-visible,.dshr-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
      @media(hover:hover){.dshr button:not(.primary):enabled:hover,.dshr-trigger:enabled:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent);color:var(--dsw-alias-label-primary)}}
      @media(max-width:640px){button.dshr-trigger{padding-inline:6px}.dshr-trigger svg{display:none}dialog.dshr{padding:12px}.dshr .row{padding-inline:10px;gap:8px}.dshr .footer .grow{flex-basis:60px}}
      @media(pointer:coarse){.dshr textarea,.dshr input{font-size:16px}.dshr button,.dshr summary{min-height:40px}}
    `;

    const icon = () => h('svg', { width:16, height:16, viewBox:'0 0 20 20', fill:'none', stroke:'currentColor', strokeWidth:1.6, strokeLinecap:'round', strokeLinejoin:'round', 'aria-hidden':true },
      h('rect', { x:3.5, y:2.5, width:13, height:15, rx:2.5 }), h('path', { d:'M7 7h6M7 10.5h6M7 14h3' }));
    const failure = code => Object.assign(new Error(code), { code });
    const nonempty = value => typeof value === 'string' && value.length > 0;

    function validList({ files, readonly, warnings }) {
      return typeof readonly === 'boolean' && Array.isArray(files) && files.every(f => nonempty(f?.path)) &&
        (warnings === undefined || (Array.isArray(warnings) && warnings.every(w => nonempty(w?.code) && nonempty(w.path))));
    }

    function decode(reply, data) {
      const invalid = data.action === 'save' ? 'uncertain' : 'response';
      if (reply?.ok !== true) throw failure(data.action === 'save' ? 'uncertain' : 'transport');
      if (reply.value === undefined) throw failure('unavailable');
      const result = reply.value?.result;
      if (typeof result?.text !== 'string') throw failure(invalid);
      let value;
      try { value = JSON.parse(result.text); } catch { throw failure(invalid); }
      if (result.kind === 'error' && typeof value?.error === 'string' && Object.hasOwn(en, value.error)) throw failure(value.error);
      if (result.kind !== 'success' || !nonempty(value?.workspace) || value.error) throw failure(invalid);
      if (data.action === 'list') {
        if (!validList(value)) throw failure(invalid);
      } else if (value.workspace !== data.workspace || value.path !== data.path || typeof value.text !== 'string' ||
          !(nonempty(value.version) || (data.action === 'read' && value.version === null))) {
        throw failure(invalid);
      } else if (data.action === 'save' && value.text !== data.text.replaceAll('\r\n', '\n')) {
        throw failure(invalid);
      }
      return value;
    }

    return {
      inject: ['slots','locale','remote','remote.commands'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(ns, 'en', en));
        ctx.effect(() => ctx.locale.register(ns, 'zh', zh));
        const tr = ctx.locale.bind(ns);
        function inject(sessionId) {
          return {
            async request(data, signal) {
              const line = '/ai-rules ' + JSON.stringify(data);
              let reply;
              try { reply = await ctx.remote.commands.execute(sessionId, line, [], signal); }
              catch { throw failure(data.action === 'save' ? 'uncertain' : 'transport'); }
              signal.throwIfAborted();
              return decode(reply, data);
            },
          };
        }
        function Rules({ request, useDocumentPortal }) {
          const Portal = useDocumentPortal();
          R.useSyncExternalStore(fn => ctx.locale.subscribe(fn), () => ctx.locale.getSnapshot());
          const dialog = R.useRef(null), busyRef = R.useRef(null);
          const [state, setState] = R.useState(null), [doc, setDoc] = R.useState(null);
          const [draft, setDraft] = R.useState(''), [name, setName] = R.useState('');
          const [error, setError] = R.useState(''), [status, setStatus] = R.useState('');
          const [busy, setBusy] = R.useState('');
          const dirty = !!doc && draft !== doc.text;
          R.useEffect(() => () => busyRef.current?.abort(), []);
          const canLeave = () => !busyRef.current && (!dirty || dialog.current.ownerDocument.defaultView.confirm(tr('discard')));
          function resetEditor() {
            setDoc(null); setDraft(''); setName(''); setError(''); setStatus('');
          }
          function close() {
            if (busy === 'loading') {
              busyRef.current?.abort(); busyRef.current = null; setBusy('');
            }
            if (!canLeave()) return;
            dialog.current.close(); setState(null); resetEditor();
          }
          async function run(label, operation) {
            if (busyRef.current) return;
            const controller = new AbortController();
            busyRef.current = controller; setBusy(label); setStatus(''); setError('');
            try { await operation(controller.signal); }
            catch (e) { if (!controller.signal.aborted) setError(Object.hasOwn(en, e?.code) ? e.code : 'transport'); }
            finally {
              if (busyRef.current === controller) { busyRef.current = null; setBusy(''); }
            }
          }
          function refresh() {
            run('loading', async signal => setState(await request({ action: 'list' }, signal)));
          }
          function open(path) {
            if (!canLeave()) return;
            run('loading', async signal => {
              const fresh = await request({ action: 'read', path, workspace: state.workspace }, signal);
              if (fresh.version === null && (state.files.some(f => f.path === path) || (doc && doc.version !== null))) {
                throw failure('missing');
              }
              setDoc(fresh); setName(''); setDraft(fresh.text);
            });
          }
          const canSave = !!doc && (dirty || doc.version === null) && !busy && !state?.readonly;
          function save() {
            if (!canSave) return;
            run('saving', async signal => {
              const saved = await request({ ...doc, action: 'save', text: draft }, signal);
              setDoc(saved); setDraft(saved.text); setStatus('saved');
              const list = await request({ action: 'list' }, signal);
              if (list.workspace !== saved.workspace) {
                resetEditor(); setStatus('switched');
              }
              setState(list);
            });
          }
          const button = (label, onClick, props = {}) => h('button', { type: 'button', onClick, disabled: !!busy, ...props }, label);
          const message = h('span', { role:'status', className:'grow success' }, status ? tr(status) : '');
          function fileList() {
            const warnings = state.warnings ?? [];
            const known = [...state.files, ...warnings].map(f => f.path.toLowerCase());
            const missing = ['AGENTS.md','CLAUDE.md','.cursorrules'].filter(path => !known.includes(path.toLowerCase()));
            const reports = new Set(warnings.map(w => `${w.path} · ${tr(Object.hasOwn(en, w.code) ? w.code : 'io')}`));
            const create = () => open(prefix + name.trim().replace(/\.mdc$/i, '') + '.mdc');
            return h(R.Fragment, null,
              status && message,
              ...[...reports].map(text => h('div', { className:'notice error', key:text }, tr('skipped') + ' · ' + text)),
              state.files.length ? h('div', { className:'list' }, ...state.files.map(({ path }) => button(
                h(R.Fragment, null, h('span', { className:'glyph' }, icon()),
                  h('span', { className:'grow' }, path.startsWith(prefix) ? path.slice(prefix.length) : path),
                  h('small', null, tr('openFile'))), () => open(path), { className:'row', key:path, title:path, 'aria-label':path })))
                : h('div', { className:'empty muted' }, tr('empty')),
              !state.readonly && h('div', { className:'create' },
                missing.length > 0 && h('div', { className:'line' }, h('span', { className:'muted' }, tr('new')),
                  ...missing.map(path => button(path, () => open(path), { key:path, className:'action' }))),
                !warnings.some(w => w.path === prefix && !['path', 'limit'].includes(w.code)) && h('details', null,
                  h('summary', null, tr('cursor')),
                  h('div', { className:'line' },
                    h('input', { className:'grow', 'aria-label':tr('name'), placeholder:tr('example'), value:name, disabled:!!busy,
                      onChange:e => setName(e.target.value), onKeyDown:e => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing && name.trim()) { e.preventDefault(); create(); }
                      } }),
                    button(tr('create'), create, { className:'action', disabled:!name.trim() || !!busy })))));
          }
          function editor() {
            return h(R.Fragment, null,
              h('div', { className:'line location' }, h('span', { className:'grow' }, doc.path),
                h('span', { className:'muted' }, dirty ? tr('dirty') : doc.version === null ? tr('pending') : '')),
              h('textarea', { value:draft, spellCheck:false, readOnly:!!busy || state.readonly, placeholder:tr('guide'),
                'aria-label':tr('editor'), onChange:e => { setDraft(e.target.value); setStatus(''); } }),
              h('div', { className:'line footer' }, message, button(tr('reload'), () => open(doc.path)),
                !state.readonly && button(tr(busy === 'saving' ? 'saving' : 'save'), save, { className:'primary', disabled:!canSave })));
          }
          return h(R.Fragment, null,
            h('style', null, css),
            button(h(R.Fragment, null, icon(), tr('open')), () => { dialog.current.showModal(); refresh(); },
              { className:'dshr-trigger', title:tr('title'), 'aria-haspopup':'dialog', 'aria-label':tr('title') }),
            h(Portal, null, h('dialog', { ref:dialog, className:'dshr', 'aria-label':tr('title'), onCancel:e => { e.preventDefault(); close(); },
              onKeyDown:e => {
                e.stopPropagation();
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
              } },
              h('div', { className:'line' }, h('span', { className:'title grow' }, tr('title'),
                state && !doc && h('span', { className:'count' }, String(state.files.length))),
                doc ? button(tr('back'), () => { if (canLeave()) resetEditor(); }) : button(tr('refresh'), refresh),
                button(tr('close'), close, { disabled:busy === 'saving' })),
              h('div', { className:'bar' }, busy && h('progress', { 'aria-label':tr(busy) })),
              state?.readonly && h('div', { className:'muted notice' }, tr('readonly')),
              error && h('div', { role:'alert', className:'notice error' }, tr(error)),
              doc ? editor() : state && fileList())));
        }
        const slot = 'conversation.input.right';
        ctx.slots.inject(slot, () => ctx.slots.register({
          name: slot, id: ns, order: 110, label: () => tr('title'), inject,
        }, props => h(Rules, { key:props.sessionId, request:props.request, useDocumentPortal:props.useDocumentPortal })));
      },
    };
  },
});
