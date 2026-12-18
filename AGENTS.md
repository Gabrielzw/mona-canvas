# Mona Canvas — AI 协作约束

> 修改本项目任何文件前，请先阅读本文件，并按需查阅 [PROJECT_PLAN.md](./PROJECT_PLAN.md)；涉及界面与交互时同时参考 [demo.html](./demo.html)。动手前简短复述本次任务命中的关键约束。

## 1. 技术栈（勿混淆）

尽管父目录名为 `vue3/`，本项目**不是 Vue**：

- **前端 (`src/`)**：React 19 + TypeScript + Vite + Zustand + `@xyflow/react` + Tailwind CSS v4 + `shadcn/ui` + beUI + `framer-motion` + `lucide-react`（包管理器：`pnpm`）
- **桌面壳与后端 (`src-tauri/`)**：Tauri 2 (Rust, Win11 WebView2) + SQLite + `tokio` + `reqwest` + `keyring` + FFmpeg Sidecar
- **定位**：Win11 单机本地优先（Local-First）、自带密钥（BYOK）的 AI 视频创作无限画布

## 2. 架构与数据红线

- **密钥安全**：API Key 必须存 Windows 凭据管理器（`keyring`）；禁止明文写入代码、SQLite `provider_configs` 或导出的 `.monacanvas.json` 模板。
- **后端统一代发**：AI API 调用、异步任务队列（`pending → submitting → polling → downloading → succeeded / failed / cancelled`）及文件下载均在 Rust 端完成，走统一的 `ChatProvider` / `ImageProvider` / `VideoProvider` 抽象，不要在前端直连第三方 API。
- **产物落盘与加载**：生成结果返回后立即下载到 `outputs/`（不要依赖云端临时 URL）；前端通过 Tauri `asset` 协议（`convertFileSrc`）加载本地大图与视频，避免 base64。
- **数据目录策略**：软件所在目录可写时优先写入 `<软件目录>\data\`；只读目录（如 `C:\Program Files\`）自动回退至 `%LOCALAPPDATA%\mona-canvas\data\`。
- **画布状态**：
  - `canvas_json` 必须携带 `schema_version`，便于后续迁移。
  - 连线遵循强类型端口校验（`text`、`image`、`video`、`audio`、`any`）。
  - Undo/Redo 仅在 `onNodeDragStop`、连线完成、属性提交时压栈，排除拖拽过程与任务进度等临时状态。

## 3. UI 与性能红线

- **视觉与交互参考**：UI 布局、视觉层级与交互细节参考 [demo.html](./demo.html)（仅作参考，勿整段照搬其单文件 HTML/CSS 或模拟数据逻辑）；`demo.html` 中未涵盖的 UI 组件与样式可参考 [beUI](https://beui.dev/)。
- **主题与色彩**：极简黑白灰基底，首次启动默认深色模式（`.dark`）；使用 `src/styles/theme.css` 中的语义 Token（`--background`、`--card`、`--border`、`--primary` 等），禁止随意写死色值。
- **同心圆角**：外容器 `rounded-3xl`，节点/面板/弹窗 `rounded-2xl`，内部子项 `rounded-lg`，按钮/标签 `rounded-full`。
- **字体与动效**：标题 `Plus Jakarta Sans`、正文 `Inter`、数字/参数/耗时 `JetBrains Mono`（配合 `tabular-nums`）；动效常量统一维护在 `src/lib/motion.ts`，根部包裹 `<MotionConfig reducedMotion="user">`。
- **WebView2 性能**：
  - 节点默认展示缩略图/封面帧，选中、悬停或点击播放时才加载原图或 `<video>`。
  - `backdrop-blur`（`surface-glass`）仅用于固定悬浮工具栏、弹窗和抽屉，**禁止挂在每个随画布缩放/拖拽的节点上**。

## 4. V1 明确不做（未经要求勿引入）

- 在线账号体系、云端同步、多人协作
- 在线 Skill 社区与付费/中转计费系统
- 3D 预演台 / 运镜轨道编辑器
- 完整非线性剪辑时间线

## 5. 详细规范入口

库表草案、目录结构、节点矩阵、Phase 路线图与首批聚合 API（即客 JIK API）适配策略见 [PROJECT_PLAN.md](./PROJECT_PLAN.md)。若实现需偏离既有决策，先与用户确认。
