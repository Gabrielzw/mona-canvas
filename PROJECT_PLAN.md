# Mona Canvas 项目规划

> 面向 **Windows 11** 的单机本地版 **AI 视频创作无限画布桌面软件**（参考 updream 的核心节点式工作流体验，聚焦 Local-First、BYOK 自填 API Key 与离线素材/任务管理）。

---

## 1. 产品定位与核心原则

- **目标用户**：希望在一块画布上串联「脚本 → 分镜提示词 → 生图 → 生视频 → 合成导出」的个人创作者与 UP 主。
- **单机本地优先（Local-First）**：所有项目、画布、素材、生成结果与任务历史均保存在本地，无强制云端账号。
- **自带密钥（BYOK）**：用户自行配置各平台 API Key，不自建中转计费服务器；后续可选接入本地 ComfyUI / Ollama。
- **防浪费设计**：生图/生视频成本高，提供节点级运行、结果历史版本保留、参数缓存与失败重试，避免重复抽卡扣费。
- **渐进式复杂度**：V1 聚焦「画布 + 节点工作流 + 云端多模型调用 + 本地资产与模板」，暂不做 3D 预演台与在线社区。

---

## 2. 技术栈选型

### 前端（`src/`）
| 层级 | 选型 | 说明 |
| --- | --- | --- |
| 框架 | React 19 + TypeScript + Vite | 原生兼容 beUI 与 React Flow 生态 |
| 状态管理 | Zustand | 管理画布、项目、任务队列、全局配置（可配 `zundo` 或快照做 Undo/Redo） |
| 无限画布 | `@xyflow/react`（React Flow） | 自定义节点、强类型连线校验、缩放拖拽、小地图与控制栏 |
| UI 与样式 | Tailwind CSS v4 + `shadcn/ui` + [beUI](https://beui.dev/) | 原生通过 shadcn CLI 接入 beUI 主题 Token 与动效组件（详见第 3 节） |
| 动效 | `framer-motion`（`motion`） | beUI 原生动效引擎，配合 `<MotionConfig reducedMotion="user">` |
| 通用工具 | `lucide-react`、React 路由（`HashRouter` 或轻量视图状态） | 图标、快捷键、拖拽与页面切换 |

### 桌面壳与本地后端（`src-tauri/`）
| 层级 | 选型 | 说明 |
| --- | --- | --- |
| 桌面框架 | Tauri 2 (Rust) + Win11 WebView2 | 包体小、内存低，无须额外挂 Go/Node 服务 |
| 本地数据库 | SQLite（`rusqlite` 或 `tauri-plugin-sql`） | 存储项目索引、画布 JSON、素材、任务、模板 |
| 异步与网络 | `tokio` + `reqwest` | 统一代发 AI API 请求、轮询异步视频任务、下载落盘、规避 CORS |
| 密钥安全 | `keyring`（Windows 凭据管理器） | 安全保存各平台 API Key，避免明文落盘 |
| 音视频处理 | FFmpeg Sidecar（随安装包打包） | 视频拼接、转码、抽首尾帧、生成缩略图、混音 |
| 文件与协议 | Tauri `asset` 协议（`convertFileSrc`） | 高效加载本地大图与视频，避免 base64 卡顿 |

---

## 3. UI 与视觉规范（原生接入 beUI）

> 说明：前端采用 **React + TypeScript + Tailwind CSS v4 + Framer Motion**，可直接原生接入 [beUI](https://beui.dev/) 与 `shadcn/ui`（源码落地到项目内，可自由修改）。
> - **主题初始化**：`npx shadcn@latest add https://beui.dev/r/theme.json`（注入 beUI 语义 Token、毛玻璃与缓动变量）
> - **组件按需安装**：通过 `npx shadcn@latest add @beui/<component>` 拉取所需动画组件、`<ThemeToggle />`、AI 对话界面等，避免整包依赖。

### 3.1 设计基调
- **极简黑白灰单色基底**：以高对比度中性色为主，将视觉焦点留给画布里的图片与视频内容。
- **精细发丝边框 + 轻量毛玻璃**：常驻浮层（画布工具栏、小地图、属性抽屉）使用半透明毛玻璃表面（`surface-glass` + `backdrop-blur`）与精细描边区分层级。
- **明暗双主题**：通过 `.dark` 类切换（**首次启动默认深色模式**，可在设置页通过动画切换浅色或跟随系统）。

### 3.2 色彩与语义 Token（Tailwind v4）
在 `src/styles/theme.css`（`@import "tailwindcss";` 下方）维护语义变量与 `@custom-variant dark`：

| Token | 作用 | 参考值（Light / Dark） |
| --- | --- | --- |
| `--background` | 主背景 / 画布底色 | `oklch(99% 0 0)` / `#151515` |
| `--card` | 节点卡片 / 面板表面 | 相对背景轻微提亮或压暗的层级表面 |
| `--foreground` / `--muted-foreground` | 主文本 / 次级说明文本 | 高对比前景（Dark 参考 `oklch(96% 0 0)`）与柔和灰 |
| `--border` / `--border-strong` | 默认发丝边框 / 输入框、聚焦与选中节点强化边框 | `--border-strong` 参考 `oklch(15% 0 0 / 0.12)` / `rgb(255 255 255 / 0.1)` |
| `--primary` / `--primary-foreground` | 实心强调按钮（如“运行”主按钮） | Light 近黑底白字 / Dark 近白底黑字 |
| `--accent` | 轻量悬停与局部高亮 | 低饱和中性高亮 |
| `--success` / `--warning` | 任务完成、进行中、警告状态 | 仅在状态点、徽标与进度提示中克制使用 |

### 3.3 字体层级
- **标题**：`Plus Jakarta Sans`（中文回退系统无衬线 / 思源黑体）
- **正文与 UI**：`Inter`
- **代码、参数、耗时与动态数字**：`JetBrains Mono`（配合 `tabular-nums`，避免进度和尺寸变化时抖动）

### 3.4 同心圆角层级
严格遵循外大内小的圆角嵌套关系：
- **大容器 / 工作区外框**：`rounded-3xl`
- **节点卡片 / 悬浮面板 / 弹窗 / 抽屉**：`rounded-2xl`
- **内部列表行 / 表单块 / 子项**：`rounded-lg`
- **按钮 / 标签 / 胶囊控件**：`rounded-full`

### 3.5 动效规范（`src/lib/motion.ts`）
统一抽取为可复用常量，避免组件内散落魔法数字：
- **`EASE_OUT`**：`[0.16, 1, 0.3, 1]`（弹窗、抽屉、节点面板入场/退场）
- **`EASE_IN_OUT`**：`[0.77, 0, 0.175, 1]`（屏内元素的平滑移动与切换）
- **`SPRING_PRESS`**：快而有分量的按钮按压反馈（约 100–160ms）
- **`SPRING_LAYOUT`**：共享布局背景与 Tab 指示器的连续空间过渡
- **无障碍降级**：在应用根部包裹 `<MotionConfig reducedMotion="user">`，遵循 `prefers-reduced-motion`，开启时移除位移/缩放/视差，仅保留透明度与颜色状态反馈

### 3.6 与 React Flow 画布的结合准则
- 节点外壳统一使用 `rounded-2xl` + `--card` + `--border`，选中/连线激活时切换为 `--border-strong` 或轻微发光轮廓。
- 顶部/底部浮动工具栏与 AI/任务抽屉使用 `surface-glass` 毛玻璃效果，画布内按钮采用 `rounded-full` 胶囊形态。
- 状态指示器克制使用单色呼吸与语义小圆点，保持高密度节点画面清爽专业。

---

## 4. 系统架构

```mermaid
flowchart LR
    subgraph UI["React 前端 (WebView2)"]
        Canvas["无限画布 (React Flow)"]
        Inspector["节点参数面板"]
        Assets["素材与项目库"]
        QueueUI["任务队列与日志"]
    end

    subgraph Core["Tauri 2 本地后端 (Rust)"]
        IPC["Commands & Events"]
        Engine["工作流执行器 (DAG)"]
        Queue["异步任务队列"]
        Adapter["AI 模型适配层 (Provider Trait)"]
        DB["SQLite 存储"]
        FS["本地文件与缓存管理"]
        FF["FFmpeg Sidecar"]
    end

    subgraph Ext["外部与本地资源"]
        CloudAPI["云端 AI API (LLM / 生图 / 生视频)"]
        LocalAI["本地 AI 服务 (可选: ComfyUI / Ollama)"]
        Disk["本地项目目录 (素材 / 成片 / 缩略图)"]
    end

    UI <-->|"IPC 调用 / 事件推送"| IPC
    IPC --> Engine
    IPC --> DB
    IPC --> FS
    Engine --> Queue
    Queue --> Adapter
    Queue --> FF
    Adapter --> CloudAPI
    Adapter -.-> LocalAI
    FS <--> Disk
    FF <--> Disk
```

---

## 5. 核心功能规划

### 5.1 无限画布与工作流引擎（V1）
- 画布基础交互：平移、缩放、框选、对齐辅助线、小地图、节点分组（Group）、快捷键（删除/复制/粘贴/适应视图）。
- 撤销/重做（Undo/Redo）与自动防抖保存（`schemaVersion` 版本号预留迁移）。
- 强类型端口与连线校验：`text`、`image`、`video`、`audio`、`any`，禁止不兼容连线。
- 执行模式：
  - **单节点运行**（最常用，省钱）
  - **从当前节点向下游运行**（局部重跑）
  - **全图拓扑顺序运行（DAG）**，自动跳过无变化或已锁定的节点。
- 每个生成节点支持**历史结果切换**（保留多次抽卡结果，可设为当前输出）。

### 5.2 节点类型矩阵
| 分类 | 节点 | 阶段 | 输入 → 输出 | 说明 |
| --- | --- | --- | --- | --- |
| 基础 | 文本 / 提示词 | V1 | 无 → `text` | 支持变量拼接（如 `{{input}}`） |
| 基础 | 图片输入 / 参考图 | V1 | 本地文件 → `image` | 拖拽导入、引用项目/全局资产 |
| 基础 | 视频输入 | V1 | 本地文件 → `video` | 支持视频参考和抽取首帧/尾帧 |
| 基础 | 音频输入 | V1 | 本地文件 → `audio` | 本地试听、视频参考 |
| AI | LLM 文本生成 | V1 | `text` (+ 可选 `image`) → `text` | 剧本扩写、分镜拆解、提示词润色 |
| AI | 图片生成 | V1 | `text` + 参考图 → `image` | 文生图、图生图、尺寸/比例参数 |
| AI | 视频生成 | V1 | `text` + 多参考（`image`、`audio`、`video`）或首帧/尾帧 `image` → `video` | 文生视频、多参考、首尾帧控制 |
| 辅助 | 抽帧节点 | V1.5 | `video` → `image` | 通过 FFmpeg 抽首帧/尾帧/指定秒帧 |
| 辅助 | 便签 / 分组框 | V1 | 无 | 标注说明与整理复杂画布 |
| 合成 | 音频 / TTS | V2 | `text` → `audio` | 配音与音效 |
| 合成 | 视频拼接导出 | V2 | 多路 `video` (+ `audio`) → `video` | 调用 FFmpeg 合成 MP4 |

### 5.3 多模型适配层（V1）
- 在 Rust 层定义统一接口：`ChatProvider`、`ImageProvider`、`VideoProvider`。
- **首批优先对接聚合中转 API**（以「[即客 JIK API](https://gzydjh.top/?docs=quickstart)」为例，并兼容其他常见 OpenAI 兼容 / New-API 类中转站）：
  - **一个站点配置复用多类能力**：支持填写 `Base URL` + `API Key`，按 `LLM / 生图 / 生视频` 分别指定模型名（支持拉取 `/models` 列表或手动输入）。
  - **协议适配策略**：
    - LLM：标准 OpenAI Chat Completions 兼容协议。
    - 生图：兼容标准 `/images/generations` 及中转站扩展参数，支持下载本地落盘。
    - 生视频：抽象「提交任务 → 轮询状态 → 下载视频」三段式异步适配器；具体端点与响应字段在 Phase 2 按目标平台（如即客 JIK API）的接口文档对齐，并预留可配置的自定义端点/字段映射。
- 每个节点可单独选择模型与参数，并支持一键测试连接与查看余额/可用状态（如平台接口支持）。

### 5.4 双层素材库与项目管理（V1）
- **项目列表页**：新建、重命名、复制、删除、打开最近项目，显示缩略图与更新时间。
- **项目素材**：仅属于当前项目的导入图、生成图、生成视频，自动按节点/类型归档。
- **全局资产（Global Assets）**：跨项目复用的角色三视图、场景参考图、常用提示词片段，解决中长视频角色/场景一致性问题。
- 生成产物自动落盘到真实文件夹，支持「在资源管理器中打开」。

### 5.5 工作流模板（本地 Skill 替代方案，V1.5）
- 将选中节点分组或整张画布导出为 `.monacanvas.json` 模板（自动脱敏 API Key，可选是否打包参考图）。
- 支持导入模板一键生成可运行流程，并附带模板说明与推荐参数。

### 5.6 异步任务队列与缓存（V1）
- 后端独立维护任务队列与并发控制（按 Provider 限流，避免触发 API 429）。
- 完整状态机：`pending → submitting → polling → downloading → succeeded / failed / cancelled`。
- 通过 Tauri Event 实时推送进度、耗时与错误信息到前端对应节点及任务面板。
- 支持任务取消、失败重试、软件重启后恢复未完成轮询任务。
- 输出结果下载到本地 `outputs/` 目录（避免云端临时 URL 过期失效）。

### 5.7 进阶功能（V2+）
- **分镜制作台 & FFmpeg 导出**：将多个视频节点按镜头顺序排列，简单裁剪/静音/叠加配音后一键导出 MP4。
- **AI Agent 对话助手**：侧边栏自然语言对话，协助改写提示词、批量拆解分镜、通过结构化 JSON 指令在画布上自动创建与连线节点。
- **本地算力直连**：接入本地 ComfyUI API（导入 workflow JSON 映射节点）和 Ollama。

---

## 6. 数据与本地目录设计

### 6.1 本地存储目录
采用**「软件同级 `data/` 目录优先 + Win11 只读目录回退」**策略，兼顾便携性与安装版权限安全：
- **开发期 / 便携版（软件位于可写目录，如 `D:\MonaCanvas\`）**：默认写入 `<软件目录>\data\`，方便整体打包迁移与清理。
- **安装到受保护目录（如 `C:\Program Files\`，普通用户无写入权限）**：自动回退到 `%LOCALAPPDATA%\mona-canvas\data\`，避免写入失败或卸载软件时误删用户生成素材。
- 设置页始终支持查看当前路径并迁移「工作空间目录」；便携版升级时需保留 `data/` 目录不被覆盖。

```text
<data_root>/
├── app.db                      # SQLite 主数据库
├── assets/
│   └── global/                 # 全局复用资产（角色/场景）
├── projects/
│   └── <project_id>/
│       ├── inputs/             # 项目导入素材
│       ├── outputs/            # AI 生成落盘图片与视频
│       └── thumbnails/         # 缩略图与视频封面帧
├── cache/                      # FFmpeg 临时文件与中间产物
└── templates/                  # 本地工作流模板 JSON
```

### 6.2 SQLite 核心表结构（草案）
- `projects`：`id`, `name`, `cover_path`, `canvas_json`, `viewport_json`, `schema_version`, `created_at`, `updated_at`
- `assets`：`id`, `scope` (`global`/`project`), `project_id`, `type` (`image`/`video`/`audio`), `file_path`, `thumb_path`, `name`, `tags_json`, `meta_json`, `created_at`
- `node_outputs`：`id`, `project_id`, `node_id`, `task_id`, `type`, `file_path`, `thumb_path`, `prompt_snapshot`, `params_json`, `is_active`, `created_at`
- `tasks`：`id`, `project_id`, `node_id`, `provider`, `model`, `task_type`, `external_task_id`, `status`, `progress`, `error_msg`, `input_json`, `output_path`, `created_at`, `finished_at`
- `provider_configs`：`id`, `name`, `kind` (`llm`/`image`/`video`), `adapter_type`, `base_url`, `default_model`, `config_json`, `enabled`, `updated_at`（API Key 存 Windows 凭据管理器，表内仅存引用 key）
- `templates`：`id`, `name`, `description`, `graph_json`, `cover_path`, `created_at`, `updated_at`

---

## 7. 建议代码目录结构

```text
mona-canvas/
├── PROJECT_PLAN.md
├── package.json
├── index.html
├── src/
│   ├── main.tsx
│   ├── App.tsx                 # 包裹 MotionConfig / ThemeProvider / 路由
│   ├── styles/
│   │   └── theme.css           # Tailwind v4 + beUI theme.json 语义 Token 与毛玻璃样式
│   ├── stores/                 # Zustand stores: project, canvas, task, asset, settings
│   ├── pages/
│   │   ├── HomePage.tsx        # 项目列表与模板入口
│   │   ├── CanvasPage.tsx      # 无限画布主工作区
│   │   └── SettingsPage.tsx    # 模型、主题与存储路径配置
│   ├── components/
│   │   ├── ui/                 # shadcn/ui 与 beUI 源码组件（CLI 安装）
│   │   ├── canvas/             # React Flow 工具栏、连线、分组、小地图
│   │   ├── nodes/              # 自定义节点组件 (Text/LLM/Image/Video/Frame)
│   │   ├── panels/             # 属性检查器、素材抽屉、任务队列面板
│   │   └── common/
│   ├── hooks/                  # 快捷键、拖拽导入、Tauri Event 监听 Hooks
│   ├── lib/                    # IPC 封装、motion.ts 动效常量、端口定义、DAG、Undo/Redo
│   └── types/                  # Canvas/Node/Task/Provider TS 类型
└── src-tauri/
    ├── Cargo.toml
    ├── tauri.conf.json
    ├── binaries/               # ffmpeg-x86_64-pc-windows-msvc.exe (sidecar)
    └── src/
        ├── main.rs / lib.rs
        ├── commands/           # 对外暴露的 Tauri Commands
        ├── db/                 # SQLite 初始化、迁移与 Repository
        ├── engine/             # DAG 拓扑解析与任务队列调度
        ├── providers/          # LLM / Image / Video 适配器实现
        ├── media/              # FFmpeg 封装、缩略图、抽帧、文件管理
        └── security/           # keyring 密钥读写
```

---

## 8. 开发路线图（分阶段里程碑）

### Phase 0：工程骨架与环境打通
- [x] 初始化 `Tauri 2 + React 19 + TypeScript + Tailwind CSS v4 + Zustand`
- [x] 初始化 `shadcn/ui`，通过 `beUI` registry 注入 `theme.json`、配置 `framer-motion` 与字体（Plus Jakarta Sans / Inter / JetBrains Mono），按需接入 `<ThemeToggle />` 等基础组件
- [x] 集成 SQLite 初始化、日志系统、全局配置与 `asset` 协议加载本地文件
- [x] 验证 Win11 打包流程与明暗双主题（默认深色）基础布局

### Phase 1：无限画布 MVP
- [x] 完成项目列表页（增删改查、打开项目）
- [x] 接入 React Flow（`@xyflow/react`），实现平移缩放、小地图、框选、自动保存
- [x] 实现基础节点（文本、图片输入、视频输入、便签/分组）与端口类型校验
- [x] 实现本地图片/视频拖拽导入节点与缩略图预览
- [x] 实现 Undo/Redo 与快捷键

### Phase 2：AI 适配层与异步任务队列
- [x] 实现设置页：聚合中转 API（如即客 JIK API url:https://gzydjh.top/）配置 + `keyring` 安全存储 API Key + 连通性测试
- [x] 实现 Rust 后端任务队列、Tauri Event 状态推送、取消/重试/启动恢复
- [x] 按目标聚合站接口文档打通首批节点执行：**LLM**、**生图**、**生视频（含多参考/首尾帧）**
- [x] 实现单节点运行、局部下游运行、结果历史版本切换与自动落盘

**使用与验证**

- 在「设置 → 模型与 API」中，主站默认使用 `https://gzydjh.top/v1`。填入密钥后点击「同步模型并保存」。即客通过 `/account` 验证凭据，从 `/models` 读取模型并分类保存。可在模型库和对应节点按名称、ID 或分辨率搜索。更改默认模型后点击「保存配置」。文本生成走 `/chat/completions`，若主站未提供聊天模型，可填写独立文本接口和密钥，再同步文本模型。
- 在画布添加生成节点，提示词可用 `{{input}}` 插入上游文本。视频可选「多参考」，或连接首帧及可选尾帧，两种模式互斥。即客模式通过 `/upload` 上传所连素材，异步生图和视频分别查询 `/images/generations/{id}` 与 `/videos/{id}`。
- `Ctrl+Enter` 运行当前生成节点，`Ctrl+Shift+Enter` 运行当前节点及下游。单独运行时读取上游选定的历史版本；同批下游等待本批结果。产物保存至项目 `outputs/`。
- 取消停止本地处理，不保证远端撤单。已有远端编号时重启自动恢复轮询，下载失败可继续查询；提交中断且没有编号时先核对平台记录，再决定是否重新提交。
- `pnpm test` 与 `cargo test --manifest-path src-tauri/Cargo.toml` 覆盖端口、队列恢复、版本切换和本地 HTTP 模拟链路。真实账号权限、计费与成片质量需用自有密钥验证。

### Phase 3：素材库、FFmpeg 抽帧与模板
- [x] 实现双层素材库（项目素材 / 全局角色场景资产）与标签检索
- [x] 集成 FFmpeg Sidecar：自动生成视频封面、抽首帧/尾帧节点
- [x] 实现工作流模板导出/导入（JSON 脱敏与复用）

**使用与验证**

- 顶部「素材库」可在当前项目与全局资产间切换。点击铅笔编辑名称和标签，用 `#角色 夜景` 组合检索标签和关键词。项目卡片上的地球图标可复制素材到全局，文件夹图标定位原文件。全局还可保存提示词片段。全局媒体加入画布时复制到项目 `inputs/`，源项目删除后仍可复用。
- SQLite 升级至 v3：已有图像、视频输出自动登记为项目素材，不重复复制文件；新增全局提示词表 `snippets`。画布仍为 `schema_version: 1`。
- 视频输入或生成节点右侧 `+` →「抽帧」→ 首帧、尾帧或指定秒数 →「抽帧」。本地任务不需要 API Key，PNG 和封面分别保存到项目 `outputs/` 与 `thumbnails/`。可切换历史版本，连接下一镜头的首帧端口，或按 `Ctrl+Shift+Enter` 连同下游一起运行。
- 视频节点选择「多参考」后可多选上传，或从画布选择已有素材。把图片、音频（MP3/WAV/M4A/AAC）、视频文件直接拖到视频生成节点，或将上游输出连到其左侧中心端口，也会自动添加参考。可用 `@Image1`、`@Audio1`、`@Video1` 引用各类素材，移除后按剩余连线顺序重新编号。即客参考视频请使用 MP4/MOV，单个上传文件上限 60 MB；素材数量和时长取决于模型。
- 在视频节点的提示词里写入 `[image1]`、`[audio1]`、`[video1]`，点击底部「自动匹配」。浮窗按同类参考素材的连线顺序预选，可改选或保留原文。确认后，同一标记在全文显示相同的素材标签。生成时按当前连线换算为 `@Image1` 等编号。已绑定的来源断开时需要重新选择，未匹配的文字保持原样。匹配只使用多参考连线，不包含首尾帧或设定卡。
- 连线吸附到有效端口时预览模式，移开即恢复，松手才提交。只有文本时默认「文生视频」，接入图片、音频或视频参考后切换为「多参考」，已有首尾帧转为参考图。只有一张参考图时，新图片连到首帧或尾帧会把原图补为另一帧；无法保留所有素材时拒绝切换。一次撤销可恢复切换前的连线和模式。
- 画布底部「模板」可导出整图或选区（含选中分组内成员），填写说明与推荐参数，按需打包静态参考图。模板使用内部序号连接节点，过滤运行状态、密钥与本地路径。参考图重新编码为 PNG，合计最多 32 MB；模板文件最多 48 MB。音频、视频及未打包的图片输入需重新指定素材。
- 「导入模板」选择 `.monacanvas.json`，校验通过后保存至工作空间 `templates/`。项目页可「用模板新建」，画布上可「插入画布」并一次撤销。导入不会自动提交生成任务。
- Windows x64 构建：可将目标平台的静态 FFmpeg 放在 `src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe`，或设置 `MONA_FFMPEG` 指向可执行文件。首次本机构建没有预置文件时从 `PATH` 复制。二进制不入 Git，Tauri 将其随安装包分发；运行时只调用应用同目录的 `ffmpeg.exe`。
- `pnpm test`、`pnpm build`、`cargo test --manifest-path src-tauri/Cargo.toml` 覆盖前端、数据库升级、跨项目复用、模板脱敏与恢复、真实三色视频抽帧；`pnpm tauri build --debug --bundles nsis` 验证 Windows 打包。

### Phase 4：分镜合成与体验打磨（V2）
- [x] 分镜列表视图（拖拽排序、简单裁剪）+ FFmpeg 一键拼接导出 MP4
- [x] 大画布性能优化（视频按需播放、离屏暂停、缩略图替换原图）
- [x] 错误提示完善、缓存清理工具、NSIS 安装包
- [x] 自动更新：GitHub Releases + Tauri 签名校验，支持启动检查、后台下载、取消、保存项目后安装并重启（见 [发布指南](./RELEASING.md)）

**使用与验证**

- 在画布右上角打开「分镜导出」。首次按画布从左到右排列视频，有选中的视频时只取选区，生成节点使用当前历史版本。可从项目库追加或重复添加视频。拖动序号或用上下键调整顺序，点击封面预览；入点、出点以秒计，出点留空表示片尾。每个镜头至少保留一帧。
- 编辑后，分镜按素材 ID 固定版本，随 `canvas_json` 的可选 `storyboard` 字段保存，兼容 `schema_version: 1`。切换节点历史版本后，用「从画布重置」重新取材，会替换原有镜头和裁剪；可立即撤销该重置。分镜不进入工作流模板。
- 每个镜头可单独静音，可从项目音频中选一条配音，从成片开头叠加。横屏 1920×1080 或竖屏 1080×1920，等比补边，24 fps 硬切，H.264 + AAC。使用随包 FFmpeg（需含 `libx264` 和 `aac`）逐段处理，导出期间可取消。完成后在项目 `outputs/` 和项目素材库查看，点击「定位文件」打开资源管理器。
- 画布达 100 个节点时启用可见区域渲染。图片悬停或单选时才加载原图，视频点击播放，同一时间只播放一个画布视频。移出视口或隐藏页面后释放播放器，回到画布时展示封面。
- 「设置 → 本地存储与缓存」查看、清理 `cache/` 内可识别的临时文件。清理与导出、模板导入互斥，跳过目录链接、诊断文件和未知文件。素材、项目、封面和成片不参与清理。
- `pnpm test`、`pnpm build`、`cargo test --manifest-path src-tauri/Cargo.toml` 验证排序、版本选择、跨项目隔离、分镜保存、真实音视频拼接、取消及缓存清理。`pnpm tauri build --bundles nsis` 构建 Windows x64 安装包，产物位于 `src-tauri/target/release/bundle/nsis/`。

### Phase 5：进阶生态（V2.5+）
- [ ] 接入本地 ComfyUI / Ollama
- [ ] 侧边栏 AI Agent 对话助手（改提示词、生成分镜、操作画布节点）
- [ ] TTS 配音与音视频合成节点

---

## 9. 关键技术风险与应对

1. **大量图片/视频节点与毛玻璃导致 WebView2 卡顿**
   - 画布节点默认展示缩略图与封面帧，仅选中/悬停/点击播放时加载原图或 `<video>`，并限制同时播放的视频数量。
   - `backdrop-blur`（`surface-glass`）仅用于固定悬浮工具栏、弹窗和抽屉，**避免挂在每个随画布缩放/拖拽的节点上**。
2. **云端生成 URL 过期 & 中途关软件丢失任务**
   - 任务一旦返回结果立即下载到本地 `outputs/`；`external_task_id` 入库 SQLite，重启后自动恢复轮询。
3. **FFmpeg 打包与体积控制**
   - 使用精简构建的静态 `ffmpeg.exe` 作为 Tauri Sidecar（必要时按需下载或随安装包附带），避免引入多余编码库。
4. **Win11 安装包与杀软误报**
   - 正式发布前配置代码签名（或使用 NSIS 标准安装流程），减少自定义后台进程，仅在需要时拉起 FFmpeg 子进程。
5. **画布数据结构演进**
   - `canvas_json` 强制携带 `schema_version`，后续增删节点字段时通过迁移函数平滑升级旧项目。
6. **Undo/Redo 性能与状态一致性**
   - 拖拽过程不压栈，仅在 `onNodeDragStop`、连线完成、属性提交时记录快照，并排除纯临时状态（如运行中进度条）。

---

## 10. V1 明确不做（Non-Goals）

- 不做在线账号体系、云端同步与多人实时协作
- 不做在线 Skill 社区与付费计费系统
- 不做 3D 预演台 / 运镜轨道编辑器
- 不做完整非线性剪辑时间线（仅在 V2 提供轻量的镜头拼接与导出）

---

## 11. Win11 开发环境清单

- Node.js（LTS）+ `pnpm`
- Rust（`rustup`，`x86_64-pc-windows-msvc` 工具链）
- Visual Studio C++ Build Tools（含 Windows SDK）
- Microsoft Edge WebView2 Runtime（Win11 默认已内置）
- FFmpeg Windows 静态构建可执行文件（Phase 3 引入）

---

## 12. 已确认决策（开工基线）

1. **默认主题**：首次启动默认**深色模式**（设置页支持切换浅色 / 跟随系统）
2. **首批 AI 接入**：优先对接**聚合中转 API**（以[即客 JIK API](https://gzydjh.top/?docs=quickstart)为首，统一抽象 OpenAI 兼容 + 异步生图/生视频适配器；Phase 2 开发时需对照其实际接口文档确认生图/生视频端点与轮询字段）
3. **默认数据目录**：**软件目录 `data/` 优先**（可写目录/便携版直接写入 `<软件目录>\data\`）；若安装到 `C:\Program Files\` 等只读目录则自动回退至 `%LOCALAPPDATA%\mona-canvas\data\`，并支持设置页手动迁移
