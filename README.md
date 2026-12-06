# 代码可读性检查工具 / Readability Web

[中文](#中文说明) | [English](#english)

> 零第三方外部依赖的代码与配置文件可读性检查工具（本地 Python 服务 + 纯静态离线网页 + CLI）。  
> Zero-dependency code & configuration readability checker featuring a local Python web UI, offline static HTML/JS scanner, and CLI mode.

---

## 中文说明

### 特性亮点

- **零外部依赖**：后端仅使用 Python 标准库，前端为纯原生 HTML/CSS/JS，100% 离线可用。
- **三种运行方式**：
  1. **本地 Python 引擎模式**：运行 `可读性检查.cmd`（或 `python -X utf8 server.py`）启动仅监听 `127.0.0.1` 的本地 HTTP 服务并自动打开网页，支持完整跨文件分析、源码上下文预览、系统默认程序打开 / 资源管理器定位以及页面关闭后的心跳自动退出。
  2. **纯静态离线浏览器模式**：直接双击 `index.html`（或部署到 GitHub Pages），通过浏览器选择本地项目文件夹即可在前端完成扫描，无需启动 Python 服务。
  3. **命令行（CLI）模式**：向 `可读性检查.cmd` 传入参数，直接透传给 `gdscript_readability.py` 执行终端检查、JSON 导出与旧报告对比。
- **高效交互界面**：
  - 深色 / 浅色双主题切换
  - 4 项核心指标卡片（已审查文件数、源码可读性负担分、AI 风格线索文件、最高频命中规则）
  - 虚拟滚动文件列表，面对数千级文件规模依然流畅筛选与排序
  - 3 标签工作区：问题明细与代码预览、规则与类型分布、扫描概览与异常
  - 支持 JSON / Markdown 报告导出、导入 JSON 报告以及加载旧 JSON 报告对比
- **多语言与 Godot 工程支持**：覆盖 GDScript、Python、JavaScript / TypeScript、C 系语言、着色器（GLSL / GDShader / HLSL / WGSL 等）、Lua、Shell / PowerShell / Batch、JSON / YAML / 键值配置，以及 Godot 资源（`.godot` / `.tscn` / `.tres` / `.import`）等。

### 检查规则模型（`code-readability-v3`）

围绕低认知负荷与线性阅读流设计，共内置 **12 项可读性规则**（本地 Python 引擎与纯静态离线扫描均已同步）：

| 规则 ID | 规则名称 | 扣分 | 检查内容 |
| --- | --- | ---: | --- |
| `COMMENT_LONG` | 冗长注释 | 2 | 单行超 110 列或连续大段超 280 列注释 |
| `COMMENT_HISTORY` | 修改记录式注释 | 1 | 流水账式修改记录或带日期的变更说明 |
| `COMMENT_BANNER` | 装饰性分隔横幅 | 1 | `====` / `----` / `────` 等无信息量横幅线 |
| `COMMENT_CODE` | 被注释掉的代码 | 1 | 遗留的死代码注释（自动豁免 `##` / `///` 文档注释） |
| `NAME_OPAQUE` | 含义不清的名称 | 2 | `tmp`/`flag1`/`val2`/`data` 等占位名及过长拼接名 |
| `NAME_LEADING_UNDERSCORE` | 前导下划线变量名 | 1 | 变量/属性前导下划线（豁免 `@export`、`_` 与 `__dunder__`） |
| `NAME_ALL_CAPS` | 全大写变量或常量 | 1 | 全大写变量/常量名（豁免 `@export` 及 Batch/Shell） |
| `CHECK_REDUNDANT` | 明显冗余的判断 | 3 | `== true`、重复变量判断、`!= null and is_instance_valid` 等 |
| `NESTING_DEEP` | 嵌套层级过深 | 2 | 控制流嵌套达 4 层及以上（自动忽略 `elif`/`else if` 平级分支） |
| `LINE_DENSE` | 晦涩单行或多语句 | 1 | 单行分号拼接多条语句或嵌套三元条件表达式 |
| `FUNC_UNUSED` | 未见引用的小函数 | 2 | 工程内未见调用的私有小函数（Python 本地引擎深度分析） |
| `FUNC_LOW_USE` | 调用一到两次的小函数 | 1 | 仅直接调用 1–2 次的过碎小函数（Python 本地引擎深度分析） |

### 快速开始

#### 1. 网页界面（推荐，Windows）

- 双击 `可读性检查.cmd` 即可在后台启动本地服务并在浏览器中打开界面。
- 或使用命令行指定参数启动本地服务：

```bash
python -X utf8 server.py --root <项目根目录>
```

可用参数：`--root`（默认扫描目录）、`--port`（指定端口，默认自动选择）、`--no-browser`、`--no-autoshutdown`。

#### 2. 纯静态离线模式

直接用现代浏览器打开 `index.html`，点击「选择目录」确认文件夹后即可在浏览器端完成扫描（注：由于浏览器安全沙盒限制，纯 `file://` 模式下不可使用系统文件定位与跨文件 Python 深度规则，推荐完整体验使用本地服务模式）。

#### 3. 命令行（CLI）模式

```bash
可读性检查.cmd --root <目标目录> --json report.json
可读性检查.cmd --root <目标目录> --compare old_report.json
```

也可直接调用 Python 核心脚本：

```bash
python -X utf8 gdscript_readability.py --root <目标目录> --top 12 --details 15
```

### 目录结构

```text
.
├── 可读性检查.cmd                 # Windows 启动器（无参数启动 Web UI，带参数走 CLI）
├── server.py                      # 本地 HTTP 服务与 API（仅限 Python 标准库）
├── index.html                     # Web UI 页面结构（支持离线直接打开）
├── styles.css                     # 浅色 / 深色双主题样式与虚拟表格布局
├── app.js                         # 前端交互逻辑与纯 JS 离线扫描引擎
├── gdscript_readability.py        # 核心可读性检查与评分引擎（支持 CLI）
├── code_readability_languages.py  # 多语言与配置文件词法识别规则
├── .gitignore
└── README.md
```

> 说明：工具检测到的冗长注释、占位命名或模板式写法线索仅作为人工复核参考，不能用于判断代码作者。

---

## English

### Highlights

- **Zero External Dependencies**: Powered exclusively by the Python standard library on the backend and vanilla HTML/CSS/JavaScript on the frontend — 100% offline-ready.
- **Three Running Modes**:
  1. **Local Python Web UI**: Double-click `可读性检查.cmd` (or run `python -X utf8 server.py`) to launch a localhost-only (`127.0.0.1`) HTTP server with full cross-file analysis, source code context preview, OS file reveal/open, and heartbeat auto-shutdown.
  2. **Offline Static Browser Mode**: Open `index.html` directly in any modern browser (or host via GitHub Pages) and select a local folder to scan completely client-side with no Python server required.
  3. **CLI Mode**: Pass arguments to `可读性检查.cmd` or `gdscript_readability.py` for terminal summaries, `--json` export, and `--compare` diffs against previous reports.
- **Responsive Workspace**:
  - Light & Dark theme toggle
  - 4 KPI summary cards (Audited Files, Source Readability Burden Score, Style Signal Files, Top Hit Rule)
  - Virtual-scrolling file table built to handle thousands of files smoothly
  - 3-tab inspector: Findings & Highlighted Code Preview, Rule & Language Distribution, and Scan Overview / Read Errors
  - One-click JSON / Markdown export, JSON report import, and baseline report comparison
- **Multi-Language & Godot Support**: Covers GDScript, Python, JavaScript / TypeScript, C-family languages, Shaders (GLSL / GDShader / HLSL / WGSL), Lua, Shell / PowerShell / Batch, JSON / YAML / INI configs, and Godot assets (`.godot` / `.tscn` / `.tres` / `.import`).

### Rule Set (`code-readability-v3`)

Designed around low cognitive load and linear reading flow, with **12 built-in rules** synchronized across the Python engine and offline browser scanner:

| Rule ID | Name | Weight | What It Checks |
| --- | --- | ---: | --- |
| `COMMENT_LONG` | Verbose Comment | 2 | Single comment > 110 cols or consecutive block > 280 cols |
| `COMMENT_HISTORY` | Changelog Comment | 1 | Inline edit logs or date-stamped modification notes |
| `COMMENT_BANNER` | Decorative Banner | 1 | Divider banners (`====`, `----`, `────`, etc.) |
| `COMMENT_CODE` | Commented-Out Code | 1 | Dead code left in comments (exempts `##` / `///` doc comments) |
| `NAME_OPAQUE` | Opaque Name | 2 | Placeholders (`tmp`, `flag1`, `val2`, `data`) or overly long names |
| `NAME_LEADING_UNDERSCORE` | Leading Underscore | 1 | Variables/fields starting with `_` (exempts `@export`, `_`, `__dunder__`) |
| `NAME_ALL_CAPS` | All-Caps Identifier | 1 | `ALL_CAPS` vars/constants (exempts `@export`, Batch, and Shell) |
| `CHECK_REDUNDANT` | Redundant Check | 3 | `== true`, duplicate var checks, redundant null + `is_instance_valid`/`isinstance` |
| `NESTING_DEEP` | Deep Nesting | 2 | Control-flow nesting ≥ 4 levels (`elif`/`else if` chains excluded) |
| `LINE_DENSE` | Dense Single Line | 1 | Multiple statements on one line or nested inline ternaries |
| `FUNC_UNUSED` | Unused Small Helper | 2 | Private small helper with no static references (Python engine) |
| `FUNC_LOW_USE` | Low-Use Small Helper | 1 | Fragmented small helper called only 1–2 times (Python engine) |

### Quick Start

#### 1. Local Web UI (Recommended on Windows)

Double-click `可读性检查.cmd`, or launch from a terminal:

```bash
python -X utf8 server.py --root <project_dir>
```

Options: `--root`, `--port`, `--no-browser`, `--no-autoshutdown`.

#### 2. Offline Static Mode

Open `index.html` directly in a modern browser and click **选择目录** (Select Directory) to scan locally in-browser. *(Note: due to browser sandbox rules, OS file reveal and Python cross-file heuristics require the Local Python Server mode.)*

#### 3. CLI Mode

```bash
python -X utf8 gdscript_readability.py --root <project_dir> --json report.json
python -X utf8 gdscript_readability.py --root <project_dir> --compare old_report.json
```

### Project Structure

```text
.
├── 可读性检查.cmd                 # Windows launcher (Web UI without args, CLI with args)
├── server.py                      # Local HTTP server & API (Python stdlib only)
├── index.html                     # Web UI entry point (works offline via file://)
├── styles.css                     # Light/dark themes & virtual-scroll layout
├── app.js                         # Frontend controller & offline JS scanner
├── gdscript_readability.py        # Core readability analyzer & CLI engine
├── code_readability_languages.py  # Multi-language & config lexical rules
├── .gitignore
└── README.md
```

> Disclaimer: Detected verbose comments, placeholder identifiers, and template-like style signals are strictly human code-review cues and must not be used to infer authorship.
