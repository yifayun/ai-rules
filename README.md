# ai-rules

作者 / Author: [yifayun](https://github.com/yifayun)

View and edit `AGENTS.md`, `CLAUDE.md`, `.cursorrules` and `.cursor/rules/*.mdc` from the DeepSeek Harness composer. Open **Rules** next to Send, select a file, and click **Save** or press **Ctrl/Cmd+S**. The editor only opens files on request. It does not inject text into model requests or change how DSH loads instructions.

Starting with 1.1.1, the panel uses an authenticated DSH Connection channel for the host owner. It never submits a chat command, even when a file operation fails. Existing history is left intact.

## 安装 / Installation

在 DeepSeek Harness 的插件管理器中选择添加插件，输入 `github:yifayun/ai-rules`，或在目标配置下使用 CLI：

```sh
dsh plugin add github:yifayun/ai-rules
```

This is a source-installable DSH bundle. No build step or npm publication is needed. The compatibility range is `^0.3.0-rc.3`.

## 使用方法

这是一个手动文本编辑器。启用后，在 DSH 会话输入框的发送键旁点击 **规则**。选择列表中的文件查看原文，编辑后点击 **保存** 或按 **Ctrl+S**（macOS 为 **Cmd+S**）。**重新读取** 从原位置载入文件，**返回列表** 可切换文件。

列表只查询文件信息。只有打开、重读或保存时才读取所选文件的正文。插件不监听聊天消息，不注册模型工具，不解析或匹配规则，也不会把正文加入模型上下文。保存仅表示文件已写入；DSH 的工作区指令加载和其他编辑器如何使用它，各自独立。

从 1.1.1 起，面板通过 DSH 的独立认证接口读写文件，仅向宿主所有者开放。操作结果和错误只在面板显示，不再提交聊天命令。升级不会删除旧记录。请先保存草稿，更新后重新加载插件并刷新页面，确保界面和宿主使用同一版本。

## 支持的文件

- 当前工作目录下的 `AGENTS.md`、`CLAUDE.md`（兼容 `agents.md`、`claude.md`）和 `.cursorrules`。
- `.cursor/rules/` 直属的 `*.mdc`。每个文件都按原文编辑，保留文件头。列表最多检查 1024 个目录项、展示 64 个 MDC 文件。

根目录中缺失的文件可从 **新建文件** 打开。展开 **新建 Cursor 规则**，输入 `frontend` 或 `frontend.mdc` 可打开对应文件。新文件从空白草稿开始，只有保存才创建。不能通过此面板删除文件或打开任意路径。

## 工作区与保存

会话决定文件所在的工作目录和主机。不搜索父目录、其他项目或个人设置。`ssh://` 工作区通过 DSH 的 SSH 文件服务读写；单独选择的执行主机使用 DSH 的执行主机协议。远程不可用时不会切换到本机副本。原生执行主机需要本插件在 DSH 宿主端能加载 Zod 4。

- 单个文件最多 64 KiB，使用不含空字符的 UTF-8 文本，保存时沿用原文件的 BOM 和 CRLF/LF 风格。
- 不编辑符号链接和特殊文件。本地和原生执行主机还会检查硬链接数；挂载的 SSH 工作区按文件服务提供的类型和权限判断，SFTP 不一定提供硬链接数。
- 只读时可查看，不可保存。保存时会检查工作区、权限和打开时的版本；发现外部修改则拒绝覆盖。断线或无法确认保存结果时不自动重试。请先复制草稿，恢复连接后重新读取原文件并核对，再决定是否合并。
- 草稿只保留在当前面板内，切换会话、重载页面或停用插件前请先保存。

## 开发验证

在源码目录使用 Node 24 运行 `npm install --ignore-scripts` 和 `npm test`。测试使用隔离项目、内存文件服务和界面事件夹具，不访问 SSH 服务器。若已设置 `DSH_INSTALL_DIR`，可用能加载该安装包的 Node 运行时分别执行：

- `test/connection.integration.mjs`：通过 DSH 的客户端和宿主连接组件读写临时文件，核对内存会话的事件完全不变。
- `test/exec-host.integration.mjs`：在本机验证 DSH 的执行主机协议。
