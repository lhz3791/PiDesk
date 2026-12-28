<div align="center">
  <h1><img src="build/icons/128x128.png" width="42" height="42" align="absmiddle" alt="" /> PiDesk</h1>
  <p><strong>并排使用 <a href="https://github.com/earendil-works/pi">Pi</a>、<a href="https://github.com/openai/codex">Codex CLI</a> 和 <a href="https://opencode.ai/">OpenCode</a></strong><br />
  桌面最多同时看四个会话。用一部 Android 手机就能切换电脑和内核，继续发指令。</p>
  <p>
    <strong><a href="https://github.com/lhz3791/PiDesk/releases/latest">下载</a></strong> ·
    <a href="#快速上手">桌面分屏</a> ·
    <a href="#如何配对多台电脑">手机配对</a> ·
    <a href="./README.md">English</a>
  </p>
</div>

<p align="center">
  <img src="docs/images/workspace.svg" width="100%" alt="一部 Android 手机分别连接 macOS、Windows 和 Linux 电脑。三台电脑的 PiDesk 窗口分别显示 Codex CLI、OpenCode 和 Pi。手机上可以查看远程会话、发送指令和选择内核。" />
</p>

## 一部手机管理多台电脑

**在手机上接着聊。** 用 Codex CLI 在 Mac mini 上改路径搜索，切到 Windows 笔记本查看 OpenCode 的构建结果，再去 Ubuntu 工作站看 Pi 跑的测试。点手机左上角的返回箭头就能换电脑，其他任务继续运行。

**在同一台电脑上换内核。** 比如让 OpenCode 给 Codex CLI 的改动补测试。等会话空闲，点输入框左上角的内核名，选择这台电脑上已安装的另一个内核。PiDesk 会在当前项目新开会话，保留原会话和默认内核。

<details>
<summary><strong>查看手机界面 · 设备、会话与内核切换</strong></summary>

<p align="center">
  <img src="docs/images/devices-dark.png" width="264" alt="Android 设备列表中已绑定五台电脑，四台在线，分别显示连接方式、运行中的会话数和可用内核" />
  <img src="docs/images/mobile-dark.png" width="264" alt="点进 Ubuntu 工作站，在手机上查看路径搜索的代码差异并继续提问" />
  <img src="docs/images/kernel-switch-dark.png" width="264" alt="手机端展开输入框上方的内核菜单，当前为 Pi，可切换到 Codex CLI 或 OpenCode" />
  <br />
  <sub>点开 Ubuntu 工作站的会话，再点输入框上方的 Pi，即可看到这台电脑上的其他内核。</sub>
</p>

每张设备卡片都列出可用内核和运行中的会话数。点「⋮」可以重命名或置顶电脑，长按可在同组内拖动排序。点击会话通知可直接回到对应电脑的对话。

</details>

### 如何配对多台电脑

1. **电脑端**打开「设置 → 远程访问」，开启后会自动显示配对二维码。想关掉窗口后继续访问，可开启「关闭窗口后后台运行」。
2. **Android 端**安装 [PiDesk APK](#下载安装)，连接到同一局域网，点「扫码添加电脑」扫描二维码。
3. **添加下一台**时，在那台电脑上也开启远程访问，再用手机点「+ → 扫一扫」扫描它的二维码。也可以选「手动配对」粘贴配对码。

局域网内可直接连接，跨网访问可[部署自己的中继服务](./relay/README.md)。会话内容在手机与电脑之间端到端加密，中继只转发密文。每台电脑都能单独撤销手机的访问权限。

## 快速上手

**装一个 CLI 就能用。** PiDesk 直接调用本机的编程工具，沿用各自的模型、凭证、扩展和会话历史。随时可以切回终端继续同一个会话。PiDesk 默认不会注入隐藏提示词或扩展。

<p align="center">
  <img src="docs/images/split-dark.png" alt="三个项目的四个会话同时展示路径搜索代码差异、接口测试、键盘导航和文档示例" width="100%" />
  <br />
  <sub>一个路径搜索功能，四个并行会话。Pi 改搜索逻辑、写文档，Codex 跑接口测试，OpenCode 加键盘导航。</sub>
</p>

1. **[安装 PiDesk](#下载安装)**。桌面端需要 [Node.js 22.12+](https://nodejs.org/)。PiDesk 会自动检测已安装的 CLI。还没装过的话，在欢迎页任选一个内核，点击「安装」，然后连接模型。
2. **打开项目**。按 `Ctrl/⌘+O` 选择项目文件夹，从侧栏打开已有会话，或按 `Ctrl/⌘+N` 新建会话。在输入框里选择内核和模型，按需调整推理强度。
3. **试试分屏**。先发出下面第一条提问，再在同一项目里新建会话，发送第二条。把侧栏里的第一个会话拖进对话区，即可并排看回复。拖动窗格标题栏可以交换位置。

| 会话     | 可以直接试试这两条提问                                                             |
| -------- | ---------------------------------------------------------------------------------- |
| 找到实现 | 这个项目在哪里处理搜索？从输入到返回结果，帮我梳理一次查询经过的函数。先别改文件。 |
| 检查测试 | 哪些测试覆盖了搜索功能？帮我检查有没有漏掉大小写和空格相关的场景。先别改文件。     |

可以把「搜索」换成自己项目里的功能。两个会话可以使用不同内核，也可以来自不同项目。桌面端同样可以点输入框左上角的内核名来切换。点击窗格就能切换提问对象，其他任务继续运行。

## 对照回复审查代码

打开右侧的 **Git** 面板，点文件看差异，展开「提交历史」追溯之前的修改，点击分支名切换分支。切到「文件」可以直接编辑代码。要追问某处改动，可以把文件拖进输入框，或粘贴一张报错截图。

<p align="center">
  <img src="docs/images/preview-dark.png" alt="在会话里追问路径中的空格如何处理，右侧 Git 面板列出变更文件和提交历史" width="100%" />
</p>

### 在长会话里找到关键一步

- **核对执行过程**。展开回复上方的摘要，按顺序查看命令和输出。向上滚动即可暂停自动跟随，新回复不会打断阅读。
- **找回当时的决定**。点左上角放大镜，跨项目搜索会话标题。打开后按 `Ctrl/⌘+F` 搜索对话内容。长会话先显示最近的消息，往上翻再加载更早的记录。
- **换个思路试试**。内核支持时，可以从之前的提问分叉、撤回消息，或在任务运行时追加指令。如果其他进程正在写入 Codex 会话，可以先只读查看已保存的历史，等占用解除后重新打开。

### 看懂上下文和费用

点击会话标题旁的圆环。图中 **64k / 200k** 是当前上下文占用，**110k** 是整个会话累计使用的 Token，包含缓存读写。

<p align="center">
  <img src="docs/images/usage-dark.png" alt="示例用量面板显示上下文占用 32%、各类 Token 用量、费用和缓存命中率" width="410" />
</p>

费用、缓存数据和手动压缩功能取决于内核和模型服务。流式输出足够长时，输入框旁还会显示首字延迟和每秒生成的 Token 数。

## 下载安装

<p align="center">
  <a href="https://github.com/lhz3791/PiDesk/releases/latest"><img src="https://img.shields.io/github/v/release/lhz3791/PiDesk?style=flat-square&color=2563eb&label=Download" alt="下载最新版本" /></a>
  <a href="#下载安装"><img src="https://img.shields.io/badge/Linux%20%7C%20Windows%20%7C%20macOS%20%7C%20Android-334155?style=flat-square" alt="支持 Linux、Windows、macOS 和 Android" /></a>
  <a href="https://github.com/lhz3791/PiDesk/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/lhz3791/PiDesk/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-16a34a?style=flat-square" alt="MIT 许可证" /></a>
</p>

在 **[GitHub Releases](https://github.com/lhz3791/PiDesk/releases/latest)** 选择对应的安装包。如果当前版本缺少某个平台，可查看[历史版本](https://github.com/lhz3791/PiDesk/releases)。

| 平台                           | 安装包                                                  | 安装方式                             |
| ------------------------------ | ------------------------------------------------------- | ------------------------------------ |
| Debian / Ubuntu · x64          | `pidesk-desktop_*_amd64.deb`                            | `sudo dpkg -i pidesk-desktop_*.deb`  |
| Fedora / RHEL / openSUSE · x64 | `pidesk-desktop-*.x86_64.rpm`                           | `sudo rpm -Uvh pidesk-desktop-*.rpm` |
| Windows 10 / 11 · x64          | `*-setup.exe` 或 `.msi`                                 | 运行安装程序                         |
| macOS 12+                      | `*_aarch64.dmg`（Apple Silicon）或 `*_x64.dmg`（Intel） | 拖入 Applications                    |
| Android 8.0+                   | `pidesk-mobile_*.apk`                                   | [添加多台电脑](#如何配对多台电脑)    |
| 可选中继服务 · Linux x64       | `pidesk-relay_*_linux-x86_64`                           | [部署指南](./relay/README.md)        |

**桌面端需要 [Node.js 22.12+](https://nodejs.org/)**，应用内安装 CLI 还需要 npm。仅支持独立 CLI。Pi 会以当前用户权限运行，打开陌生项目前请先检查仓库中的 `.pi` 目录。

<details>
<summary><strong>配置模型、管理内核和设置自动更新</strong></summary>

如果缺少默认内核，在欢迎页选择 Pi、OpenCode 或 Codex CLI，点击「安装」或「继续」，再选择「沿用已有配置并开始」，或填写 API 地址、密钥和模型 ID。启动会话后，所选内核会成为默认内核。

在「设置 → 内核管理」中可以切换默认内核、安装其他 CLI、打开配置目录或更新已安装的 CLI。设置里还能管理当前内核支持的模型服务、MCP 服务和本地技能。

新安装的 CLI 使用 npm 安装到当前用户目录，启动文件位于 `~/.local/bin`。即使目录不在终端的 PATH 中，PiDesk 也能识别。

自动更新默认关闭。开启后，PiDesk 会在会话结束、窗口退到后台等时机随机检查更新，要求所有会话空闲，两次后台检查至少间隔 12 小时。不会自动安装缺失的内核。随时可以手动检查。若 Codex 有托管的后台服务，更新命令可能重启该服务，因此需要手动点击更新。其他无法识别安装来源的 CLI 请用原包管理器更新。

使用桌面端和 Android 客户端的应用内更新时，PiDesk 会校验更新签名。

</details>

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
