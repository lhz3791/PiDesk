<div align="center">
  <img src="build/icons/128x128.png" width="84" height="84" alt="PiDesk" />
  <h1>PiDesk</h1>
  <p><strong>为 <a href="https://github.com/earendil-works/pi">pi</a>、<a href="https://github.com/openai/codex">Codex CLI</a> 与 <a href="https://opencode.ai/">OpenCode</a> 编程 Agent 打造的轻量、原生桌面工作台。</strong></p>
  <p>
    <a href="./README.md">English</a> · <strong>简体中文</strong>
  </p>
  <p>
    <a href="https://github.com/lhz3791/PiDesk/releases/latest">
      <img src="https://img.shields.io/github/v/release/lhz3791/PiDesk?style=flat-square&color=2563eb&label=Release" alt="最新版本" />
    </a>
    <a href="https://github.com/lhz3791/PiDesk/actions/workflows/ci.yml">
      <img src="https://img.shields.io/github/actions/workflow/status/lhz3791/PiDesk/ci.yml?style=flat-square&label=CI" alt="CI" />
    </a>
    <img src="https://img.shields.io/badge/Platform-Linux%20%7C%20Windows%20%7C%20macOS%20%7C%20Android-475569?style=flat-square" alt="支持平台" />
    <a href="./LICENSE">
      <img src="https://img.shields.io/badge/License-MIT-16a34a?style=flat-square" alt="MIT 许可证" />
    </a>
  </p>
  <p>
    <a href="#下载安装">下载安装</a> ·
    <a href="#核心特性">核心特性</a> ·
    <a href="#远程访问与手机客户端">远程访问</a> ·
    <a href="#为什么选择-pidesk">为什么选择 PiDesk</a> ·
    <a href="#快捷键">快捷键</a> ·
    <a href="#从源码构建">从源码构建</a>
  </p>
</div>

<br />

<p align="center">
  <img src="docs/images/split-dark.png" alt="PiDesk 暗色四分屏：同时查看代码修改、接口测试、键盘操作和接口文档" width="100%" />
  <br />
  <sub>三个项目，四个并排会话（Pi / Codex CLI / OpenCode） · <a href="docs/images/split-light.png">查看浅色英文界面</a></sub>
</p>

## 为什么选择 PiDesk？

PiDesk 把本机的 Pi、Codex CLI 和 OpenCode 会话放在同一个桌面窗口里。可以在一个窗格查看代码变更，同时在另一个项目里跟进测试。

- **沿用已有配置。** PiDesk 通过 `pi --mode rpc`、`codex app-server` 和 `opencode acp` 连接各内核。模型、凭证、扩展和历史仍由各自的 CLI 管理，随时可以切回终端继续工作。
- **按需加载。** 打开长会话时先展示最近的消息，向上翻阅时再加载更早的记录。最多可以同时查看四个会话。
- **原生桌面应用。** 基于 Tauri 和 Rust 构建。应用内更新会校验发布清单的签名和安装包的大小及 SHA-256 摘要。
- **手机端远程接续。** 扫码即可配对电脑，支持局域网直连与自建端到端加密中继服务器（`pidesk-relay`），在手机上管理多台设备并随时接续桌面会话。

## 下载安装

前往 **[GitHub Releases](https://github.com/lhz3791/PiDesk/releases/latest)** 查看本次发布提供的安装包。如果缺少对应平台的版本，可查看[历史发布](https://github.com/lhz3791/PiDesk/releases)。

| 平台                                  | 安装包                                       | 说明                                                                    |
| ------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------- |
| **Linux (Debian / Ubuntu)**           | `pidesk-desktop_*_amd64.deb`                 | `sudo dpkg -i pidesk-desktop_*.deb`                                     |
| **Linux (Fedora / RHEL / openSUSE)**  | `pidesk-desktop-*.x86_64.rpm`                | `sudo rpm -Uvh pidesk-desktop-*.rpm`                                    |
| **Windows 10 / 11 (x64)**             | `pidesk-desktop_*_x86_64-setup.exe` / `.msi` | 用户级安装，支持静默应用内升级                                          |
| **macOS 12+ (Apple Silicon / Intel)** | `PiDesk_*_aarch64.dmg` / `PiDesk_*_x64.dmg`  | 拖入 Applications 即可使用                                              |
| **Android 8.0+（手机客户端）**        | `pidesk-mobile_*.apk`                        | 直接安装，支持多设备管理、扫码配对与在线升级                            |
| **中继服务器（Linux x64）**           | `pidesk-relay_*_linux-x86_64`                | 可选单文件无状态 E2EE 中继，详见 [`relay/README.md`](./relay/README.md) |

> **运行前提** — 本机需安装 [Node.js 22.12+](https://nodejs.org/)。在应用内安装 CLI 还需要 npm。PiDesk 会自动检测已有的 CLI。

### 安装和更新内核

如果未检测到默认内核，可在欢迎页选择 Pi、OpenCode 或 Codex CLI，点击「安装」或「继续」。接着沿用已有配置，或填写 API 地址、密钥和模型 ID，保存后即可开始对话。所选内核会设为默认内核，无需打开终端或重启应用。

在 **设置 → 内核管理** 中可以选择默认内核、补装其他 CLI、单独更新或全部更新。点击内核名称或左侧单选按钮即可设为新会话的默认内核。鼠标悬停在文件夹图标上可查看配置目录路径，点击即可在系统文件管理器中打开该目录。新安装的 CLI 使用 npm 安装到当前用户目录，启动文件位于 `~/.local/bin`。即使目录不在终端的 PATH 中，PiDesk 也能识别。仅支持独立 CLI。

自动更新默认关闭。开启后，PiDesk 会在会话结束、窗口退到后台等时机随机检查更新，要求所有会话空闲，两次后台检查至少间隔 12 小时。不会自动安装缺失的内核。随时可以手动检查。若 Codex 有托管的后台服务，更新命令可能重启该服务，因此需要手动点击更新。其他无法识别安装来源的 CLI 请用原包管理器更新。

## 核心特性

### 从单会话到四分屏

在对话里查看代码差异，右侧对照 Git 变更文件和提交历史。把左侧栏的其他会话拖进对话区就能分屏，拖动窗格标题栏还能调整排列顺序。

<p align="center">
  <img src="docs/images/preview-dark.png" alt="PiDesk 单会话中的工具调用摘要、路径搜索改动、回归测试与 Git 面板" width="100%" />
  <br />
  <sub>暗色主题 · 简体中文 · <a href="docs/images/preview-light.png">查看浅色英文界面</a></sub>
</p>

### 跟进回复，随时翻阅历史

- **查看进度。** 连续的思考和工具调用默认合并为一行。运行时可以看到当前命令，结束后显示思考轮数和命令执行次数。点击摘要可按顺序查看详情。
- **控制滚动。** 上翻时，新回复不会打断阅读。发送消息或在回复中追加指令后，会话自动回到底部并跟随输出。再次上翻即可暂停。
- **只读查看。** 当 Codex 报告会话已被其他写入进程占用且历史可读时，PiDesk 在原窗格展示历史并隐藏输入框。占用解除后，重新打开会话即可继续。

### 查看上下文和用量

点击会话标题旁的圆环，查看当前上下文占用和整个会话累计使用的 Token。内核提供相应数据时，还会显示缓存命中率和费用合计。支持手动压缩的内核可在这里点击「压缩」。

<p align="center">
  <img src="docs/images/usage-dark.png" alt="示例会话的上下文占用、Token 分类、费用合计与缓存命中率" width="410" />
</p>

当输出产生速率读数时，会同步显示首字延迟与每秒生成 Token 数——桌面宽屏下位于输入框上下文栏右侧，手机端或窄屏下自动转为悬浮在输入框右上角的轻巧浮标；没有速率读数时自动隐藏。

### 远程访问与手机客户端

无需依赖第三方云服务，随时在手机上访问并接续电脑端的 Pi、Codex CLI 与 OpenCode 会话：

- **扫码配对与多设备管理。** 在桌面端打开 **设置 → 远程访问** 开启开关，手机 App 扫码即可完成配对；支持同时管理多台电脑、窗口关闭后后台驻留响应，以及随时在桌面端吊销已配对设备。
- **局域网直连 + 可选自建中继。** 同局域网优先加密直连；外出跨网时可配置自建的轻量级中继服务器 [`pidesk-relay`](./relay/README.md)（单文件 Rust 二进制，约 800 KB，可部署在任意 Linux 云主机并搭配 Caddy / Nginx 提供 `wss://`）。
- **端到端加密（E2EE）。** 所有对话、工具输出与历史记录在电脑和手机之间通过 ECDH P-256 + HKDF-SHA256 + AES-256-GCM 端到端加密，中继服务器仅转发密文帧，并支持配置共享令牌（`PIDESK_RELAY_SECRET`）防止未授权接入。
- **移动端适配与在线升级。** 手机客户端复用 PiDesk 完整对话体验，窄屏下自动将思考级别、审批策略、沙盒权限等次级下拉收纳进统一参数面板（不精简任何功能），Android APK 支持签名校验的应用内在线升级。

### 项目与会话操作

- 在输入框中选择内核、模型和推理强度。在设置中管理模型服务和 MCP 服务。
- 从右侧面板打开和编辑文件、切换分支、对比差异或查看提交记录。可将文件拖入输入框，也可粘贴图片。
- 使用 `Ctrl/⌘+F` 搜索当前会话。内核支持时，可从历史节点分叉、撤回消息或在回复过程中追加指令。

## 快捷键

| 快捷键                     | 功能                                         |
| -------------------------- | -------------------------------------------- |
| `Enter`                    | 发送消息（运行中按内核能力引导或续发）       |
| `Shift+Enter`              | 换行                                         |
| `Esc`                      | 中断当前运行 / 关闭弹窗或菜单 / 退出多选模式 |
| `Cmd/Ctrl+N`               | 使用当前内核新建会话                         |
| `Cmd/Ctrl+O`               | 打开工作区文件夹                             |
| `Cmd/Ctrl+F`               | 在当前会话内全文搜索                         |
| `Cmd/Ctrl+P`               | 循环切换当前内核的模型（优先常用模型）       |
| `Cmd/Ctrl+1..9`            | 快速切换到第 1–9 个已打开项目                |
| `Cmd/Ctrl+S`               | 保存文件编辑器中的修改                       |
| `Cmd/Ctrl+A`               | 全选会话（多选模式下）                       |
| `Delete` / `Backspace`     | 删除选中会话（多选模式下）                   |
| `Cmd/Ctrl+Shift+Backspace` | 删除选中会话                                 |

## 从源码构建

<details>
<summary><strong>Linux / Windows / macOS 本地编译命令</strong></summary>

### Linux（主开发平台）

需要稳定版 Rust/Cargo、Node.js 22.12+、WebKitGTK 4.1 与 GTK 3 开发包（`libwebkit2gtk-4.1-dev`、`libgtk-3-dev`）、Linux 5.6+（`openat2`），以及 `xdg-open`、`notify-send`、`xclip`。

```bash
npm install
npm run tauri:dev     # 编译并启动调试版桌面端
npm run tauri:build   # 构建前端资源、辅助脚本与 Rust 调试二进制
npm run tauri:deb     # 打包 Debian/Ubuntu .deb -> release/
npm run tauri:rpm     # 打包 Fedora/RHEL .rpm -> release/（需安装 rpmbuild）
npm run verify        # 运行 ESLint、Prettier、TypeScript 与 Vitest
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

### Windows 10 / 11

需要 Node.js 22.12+、稳定版 Rust（`x86_64-pc-windows-msvc`）、Visual Studio C++ Build Tools 和 WebView2 Runtime。

```powershell
npm install
npm run tauri:dev
npm run tauri:win:installer
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

### macOS 12+

需要 Node.js 22.12+、稳定版 Rust（`aarch64-apple-darwin` / `x86_64-apple-darwin`）与 Xcode Command Line Tools。

```bash
npm install
npm run tauri:dev
npm run tauri:mac:installer
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

### Android 手机客户端与中继服务器

编译 Android APK 需要 JDK 17 与 Android SDK（API 35）；编译独立中继服务器仅需稳定版 Rust/Cargo。

```bash
npm run mobile:apk                                      # 构建移动端前端资源、运行单测并打包 APK
cargo build --locked --release --manifest-path relay/Cargo.toml
cargo test --locked --manifest-path relay/Cargo.toml
```

中继服务器的 systemd、Caddy 与 Nginx 部署模板详见 [`relay/README.md`](./relay/README.md)。

</details>

<details>
<summary><strong>架构与技术细节</strong></summary>

```text
src-tauri/              跨平台 Tauri/Rust 宿主、多引擎原生驱动与系统服务
  src/
    pi_backend.rs       Pi RPC 驱动（`pi --mode rpc`）
    codex_backend*      Codex app-server 驱动（`codex app-server --stdio`）
    acp_backend*        ACP 驱动（`opencode acp` 及兼容 Agent）
    harness*            内置引擎注册表、CLI 探测与能力描述
    session_index*      Codex / ACP 会话本地索引与远端同步
    agent*              三阶段打开、空闲进程原地复用、回收与生命周期
    remote/             局域网 WebSocket 宿主、E2EE 配对加密、二维码生成与中继客户端
mobile/                 原生 Android 客户端（Jetpack Compose + WebViewAssetLoader + 签名在线更新）
relay/                  独立无状态 E2EE WebSocket 中继二进制及部署模板（systemd / Caddy / Nginx）
src/
  main/                 一次性 Node 兼容辅助脚本（config.cjs）
    tauri.ts            由 Rust 通过 stdin JSON 调用的入口
    app/                桌面设置、工作区与状态管理
    features/runtime/   pi CLI 探测与运行时解析
    features/sessions/  会话 JSONL 读取与编辑
    features/           git、mcp（Pi/Codex/OpenCode）、providers、trust、updates、workspace
    platform/           atomic-write、codex-toml、opencode-config 等底层封装
  renderer/src/
    app/                窗口外壳、Tauri IPC 桥接、详情缓存与 Zustand 状态库
    features/chat/      对话流、路径缓存、尾部分页、输入框、流式事件归并
    features/sessions/  侧边栏项目树、引擎标识、预览与会话操作
    features/split/     多窗格分屏独立状态管理
    features/           workspace、viewer、models、settings、dialogs、status、notices
    shared/{ui,lib}/    通用组件与纯函数库
    i18n/               中英文词条（en 定义键名，zh 逐项校验）
  shared/protocol/      IPC 契约与统一线协议类型
  shared/domain/        引擎、设置、内容、错误与压缩相关纯逻辑
```

- **零注入、零重复实现** — PiDesk 不会向任何 Agent 注入隐藏系统提示词或私有扩展；模型请求、工具调用、上下文压缩与消息队列全部交由当前引擎原生负责。
- **休眠启动、进程复用与尾部分页** — 冷启动直接读取本地历史渲染界面；切换会话原地复用 Pi / Codex / OpenCode 空闲进程并即刻展示路径缓存预览，长会话首屏仅加载尾部消息并按需向上补载；闲置 `pi` 子进程支持异步 V8 GC 提示（可通过 `PIDESK_IDLE_GC=0` 关闭），超过 1 KiB 的工具输出按需从有界临时文件加载。
- **CLI 查找顺序** — `PIDESK_CLI`（或 `piCliPath` 设置）→ 安装包内置 `resources/pi-cli/cli.js` → 工作区 `node_modules/@earendil-works/pi-coding-agent` → `PATH` 中的 `pi` → `~/.pi/agent/install/releases/` 最新版本。
- **Linux 高级环境变量** — `PIDESK_GTK_BACKGROUND=1` 恢复 GTK 背景绘制，`PIDESK_CURSOR_BLINK=1` 恢复输入框光标闪烁，`GTK_USE_PORTAL=0` 优先使用 GTK 原生文件选择器。

</details>

<details>
<summary><strong>安全说明与项目信任</strong></summary>

`pi` 会以当前用户权限执行命令与修改文件，PiDesk 不额外提供沙箱。打开工作区时默认授予当前进程范围的 `.pi` 资源临时信任（界面会弹出提示，可随时设为永久信任或拒绝加载）；打开来路不明的仓库前，请先检查其 `.pi` 目录内容。详见 pi 官方[安全文档](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md)。

PiDesk 桌面端本身启用了严格 WebView CSP，将文件读写、Git 与本地路径打开严格限制在已打开的工作区内（Linux 使用 `openat2` + `RESOLVE_BENEATH` 防符号链接逃逸），且所有应用内更新包在安装前均强制校验 Ed25519 签名、字节大小与 SHA-256。

</details>

## 开源协议

基于 [MIT](./LICENSE) 协议开源。PiDesk 是非官方社区客户端，与 [pi](https://github.com/earendil-works/pi) 官方项目无隶属关系。
