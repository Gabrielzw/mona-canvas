import { Thumbnail } from "@/components/common/Thumbnail";
import { open, save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { track } from "@/lib/import-media";
import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  Archive,
  ArchiveRestore,
  Copy,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Pencil,
  Search,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { TemplateLibrary } from "@/components/panels/Templates";
import { Button } from "@/components/ui/button";
import { isDesktopRuntime, openProjectFolder, toAssetUrl } from "@/lib/ipc";
import { TRANSITION_PANEL } from "@/lib/motion";
import { useProjectStore } from "@/stores/project";
import { useSettingsStore } from "@/stores/settings";
import type { ProjectSummary } from "@/types/canvas";
import type { SystemInfo } from "@/types/system";

interface HomePageProps {
  systemInfo: SystemInfo | null;
  onOpenProject: (id: string) => void;
}

function formatUpdatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const now = Date.now();
  const diffSec = Math.max(0, Math.floor((now - date.getTime()) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return date.toLocaleDateString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function HomePage({ systemInfo, onOpenProject }: HomePageProps) {
  const projects = useProjectStore((s) => s.projects);
  const loading = useProjectStore((s) => s.loading);
  const error = useProjectStore((s) => s.error);
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const createProject = useProjectStore((s) => s.createProject);
  const renameProject = useProjectStore((s) => s.renameProject);
  const duplicateProject = useProjectStore((s) => s.duplicateProject);
  const deleteProject = useProjectStore((s) => s.deleteProject);
  const setActiveView = useSettingsStore((s) => s.setActiveView);

  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyProjectId, setBusyProjectId] = useState<string | null>(null);
  const [backupStatus, setBackupStatus] = useState("");
  const [backupBusy, setBackupBusy] = useState(false);
  async function backup(project?: ProjectSummary) {
    if (backupBusy) return;
    setBackupBusy(true);
    setBackupStatus("");
    setActionError(null);
    const filters = [{ name: "Mona Canvas 项目备份", extensions: ["monabackup"] }];
    try {
      if (project) {
        const path = await save({filters, title:"备份完整项目", defaultPath:`${project.name.replace(/[\\/:*?"<>|]/g,"_")}.monabackup`});
        if (!path) return;
        setBackupStatus(`正在备份「${project.name}」的素材、版本和分镜…`);
        await track(invoke<void>("backup_project", {projectId: project.id, path}));
        setBackupStatus(`备份完成 · ${path}`);
      } else {
        const path = await open({filters, title:"恢复为独立项目", multiple:false});
        if (!path) return;
        setBackupStatus("正在校验备份并恢复为独立项目…");
        const id = await track(invoke<string>("restore_project_backup", {path}));
        await useProjectStore.getState().fetchProjects();
        setBackupStatus("项目已恢复");
        onOpenProject(id);
      }
    } catch (e) { setBackupStatus(""); setActionError(String(e)); }
    finally { setBackupBusy(false); }
  }

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const isDesktop = isDesktopRuntime();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) => p.name.toLowerCase().includes(q));
  }, [projects, query]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim() || `未命名项目 ${projects.length + 1}`;
    setSubmitting(true);
    setActionError(null);
    try {
      const created = await createProject(trimmed);
      setNewName("");
      setCreating(false);
      onOpenProject(created.id);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRenameSubmit = async (id: string) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenamingId(null);
      return;
    }
    setActionError(null);
    try {
      await renameProject(id, trimmed);
      setRenamingId(null);
    } catch (err) {
      setActionError(String(err));
    }
  };

  const handleDuplicate = async (id: string) => {
    setActionError(null);
    if (busyProjectId) return;
    setBusyProjectId(id);
    try {
      await duplicateProject(id);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setBusyProjectId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setActionError(null);
    if (busyProjectId) return;
    setBusyProjectId(id);
    try {
      await deleteProject(id);
      setConfirmDeleteId(null);
    } catch (err) {
      setActionError(String(err));
    } finally {
      setBusyProjectId(null);
    }
  };

  const handleOpenFolder = async (id: string) => {
    setActionError(null);
    try {
      await openProjectFolder(id);
    } catch (err) {
      setActionError(String(err));
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-8">
      <div className="mx-auto flex max-w-6xl flex-col gap-6">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
              项目工作台
            </h1>
            <p className="text-xs text-muted-foreground">
              Local-First 单机项目 · 画布与素材保存在{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                {systemInfo ? systemInfo.dataPaths.projectsDir : "<data_root>/projects/"}
              </code>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" className="rounded-full" disabled={backupBusy || !isDesktop} onClick={()=>void backup()}>
              <ArchiveRestore/>恢复备份
            </Button>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索项目或模板..."
                className="h-8 w-52 rounded-full border border-border-strong bg-card pr-3 pl-8 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
              />
            </div>

            <Button
              size="sm"
              className="rounded-full"
              disabled={!isDesktop}
              onClick={() => {
                setCreating(true);
                setActionError(null);
              }}
            >
              <FolderPlus className="size-3.5" />
              新建项目
            </Button>
          </div>
        </div>

        {backupStatus && <p role="status" className="break-all text-xs text-muted-foreground">{backupStatus}</p>}
        {/* Inline create project form */}
        <AnimatePresence>
          {creating && (
            <motion.form
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={TRANSITION_PANEL}
              onSubmit={(e) => void handleCreate(e)}
              className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-border-strong bg-card p-4"
            >
              <input
                type="text"
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={`输入项目名称（默认：未命名项目 ${projects.length + 1}）`}
                maxLength={120}
                className="h-9 min-w-[240px] flex-1 rounded-lg border border-border-strong bg-background px-3 text-xs text-foreground outline-none focus:border-ring"
              />
              <Button
                type="submit"
                size="sm"
                className="rounded-full"
                disabled={submitting}
              >
                <Check className="size-3.5" />
                {submitting ? "创建中..." : "创建并打开"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="rounded-full"
                onClick={() => {
                  setCreating(false);
                  setNewName("");
                }}
              >
                <X className="size-3.5" />
                取消
              </Button>
            </motion.form>
          )}
        </AnimatePresence>

        {!isDesktop && (
          <div className="rounded-2xl border border-warning/30 bg-card px-4 py-3 text-xs text-muted-foreground">
            当前为浏览器预览模式。请运行{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
              pnpm tauri dev
            </code>{" "}
            在 Win11 桌面端创建、持久化并导入本地素材。
          </div>
        )}

        {(error || actionError) && (
          <div className="rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive">
            {actionError || error}
          </div>
        )}

        {/* Section header */}
        <TemplateLibrary query={query} onOpenProject={onOpenProject} />
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h2 className="font-display text-sm font-semibold text-foreground">最近项目</h2>
            <Badge
              variant="secondary"
              className="rounded-full px-2 py-0 font-mono text-[11px] tabular-nums"
            >
              {filtered.length}
            </Badge>
          </div>
          <button
            type="button"
            onClick={() => setActiveView("settings")}
            className="inline-flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          >
            <HardDrive className="size-3" />
            {systemInfo
              ? `SQLite ${systemInfo.db.sqliteVersion} · schema v${systemInfo.db.schemaVersion}`
              : "环境诊断"}
          </button>
        </div>

        {/* Projects Grid */}
        {loading && projects.length === 0 ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((k) => (
              <div
                key={k}
                className="h-56 animate-pulse rounded-2xl border border-border bg-card"
              />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-3xl border border-dashed border-border-strong bg-card/60 px-6 py-16 text-center">
            <div className="flex size-12 items-center justify-center rounded-2xl border border-border-strong bg-muted text-foreground">
              <Workflow className="size-5" />
            </div>
            <div className="space-y-1">
              <div className="font-display text-base font-semibold text-foreground">
                {projects.length === 0 ? "还没有本地项目" : "没有匹配的项目"}
              </div>
              <p className="max-w-sm text-xs text-muted-foreground">
                {projects.length === 0
                  ? "点击「新建项目」创建你的第一个无限画布，支持本地图片/视频拖拽导入与自动保存。"
                  : "尝试更换搜索关键词，或清空搜索框查看全部项目。"}
              </p>
            </div>
            {projects.length === 0 && isDesktop && (
              <Button
                size="sm"
                className="mt-1 rounded-full"
                onClick={() => setCreating(true)}
              >
                <FolderPlus className="size-3.5" />
                新建第一个项目
              </Button>
            )}
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                isActive={project.id === activeProjectId}
                isRenaming={renamingId === project.id}
                renameDraft={renameDraft}
                isConfirmingDelete={confirmDeleteId === project.id}
                busy={busyProjectId !== null}
                onOpen={() => onOpenProject(project.id)}
                onStartRename={() => {
                  setRenamingId(project.id);
                  setRenameDraft(project.name);
                  setConfirmDeleteId(null);
                }}
                onRenameChange={setRenameDraft}
                onRenameCommit={() => void handleRenameSubmit(project.id)}
                onRenameCancel={() => setRenamingId(null)}
                onDuplicate={() => void handleDuplicate(project.id)}
                onBackup={() => void backup(project)}
                onOpenFolder={() => void handleOpenFolder(project.id)}
                onRequestDelete={() => setConfirmDeleteId(project.id)}
                onCancelDelete={() => setConfirmDeleteId(null)}
                onConfirmDelete={() => void handleDelete(project.id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface ProjectCardProps {
  project: ProjectSummary;
  isActive: boolean;
  isRenaming: boolean;
  renameDraft: string;
  isConfirmingDelete: boolean;
  busy: boolean;
  onOpen: () => void;
  onStartRename: () => void;
  onRenameChange: (val: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onDuplicate: () => void;
  onBackup: () => void;
  onOpenFolder: () => void;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}

function ProjectCard({
  project,
  isActive,
  isRenaming,
  renameDraft,
  isConfirmingDelete,
  busy,
  onOpen,
  onStartRename,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  onDuplicate,
  onBackup,
  onOpenFolder,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: ProjectCardProps) {
  const coverUrl = toAssetUrl(project.coverPath);
  const [brokenCover, setBrokenCover] = useState("");

  return (
    <div
      className={
        isActive
          ? "group flex flex-col overflow-hidden rounded-2xl border border-primary/60 bg-card transition-colors"
          : "group flex flex-col overflow-hidden rounded-2xl border border-border bg-card transition-colors hover:border-border-strong"
      }
    >
      {/* Cover */}
      <button
        type="button"
        disabled={busy}
        onClick={onOpen}
        className="canvas-dot-grid relative aspect-video w-full overflow-hidden border-b border-border text-left"
      >
        {coverUrl && coverUrl !== brokenCover ? (
          <Thumbnail
            path={project.coverPath}
            alt={project.name}
            loading="lazy"
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            onError={() => setBrokenCover(coverUrl)}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-muted-foreground/45">
            <Workflow className="size-8" />
          </div>
        )}
        <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
          {isActive && (
            <span className="rounded-full border border-media-foreground/15 bg-media/75 px-2 py-0.5 font-mono text-[10px] text-media-foreground">
              当前打开
            </span>
          )}
        </div>
        <div className="absolute right-2.5 bottom-2.5 rounded-full border border-media-foreground/15 bg-media/70 px-2 py-0.5 font-mono text-[10px] tabular-nums text-media-foreground">
          {project.nodeCount} 节点 · {project.edgeCount} 连线
        </div>
      </button>

      {/* Info & Actions */}
      <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
        <div className="space-y-1">
          {isRenaming ? (
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                autoFocus
                value={renameDraft}
                onChange={(e) => onRenameChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") onRenameCommit();
                  if (e.key === "Escape") onRenameCancel();
                }}
                maxLength={120}
                className="h-7 min-w-0 flex-1 rounded-lg border border-border-strong bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
              />
              <button
                type="button"
                onClick={onRenameCommit}
                title="保存名称"
                className="flex size-7 items-center justify-center rounded-full bg-primary text-primary-foreground"
              >
                <Check className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={onRenameCancel}
                title="取消"
                className="flex size-7 items-center justify-center rounded-full border border-border text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={onOpen}
              className="block w-full truncate text-left font-display text-sm font-semibold text-foreground hover:underline"
              title={project.name}
            >
              {project.name}
            </button>
          )}
          <div className="font-mono text-[11px] tabular-nums text-muted-foreground">
            更新于 {formatUpdatedAt(project.updatedAt)}
          </div>
        </div>

        {isConfirmingDelete ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-1.5">
            <span className="text-[11px] text-destructive">确认删除项目与本地素材？</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onConfirmDelete}
                disabled={busy}
                className="rounded-full bg-destructive px-2.5 py-0.5 text-[11px] font-medium text-destructive-foreground"
              >
                删除
              </button>
              <button
                type="button"
                onClick={onCancelDelete}
                className="rounded-full px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-1 pt-0.5">
            <Button
              variant="secondary"
              size="xs"
              className="rounded-full px-3 text-[11px]"
              disabled={busy}
              onClick={onOpen}
            >
              打开画布
            </Button>
            <div className="flex items-center gap-0.5">
              <CardIconBtn title="重命名" onClick={onStartRename}>
                <Pencil className="size-3.5" />
              </CardIconBtn>
              <CardIconBtn title="备份完整项目" onClick={onBackup} disabled={busy}>
                <Archive className="size-3.5" />
              </CardIconBtn>
              <CardIconBtn title="复制项目" onClick={onDuplicate} disabled={busy}>
                <Copy className="size-3.5" />
              </CardIconBtn>
              <CardIconBtn title="在资源管理器中打开" onClick={onOpenFolder}>
                <FolderOpen className="size-3.5" />
              </CardIconBtn>
              <CardIconBtn title="删除项目" danger onClick={onRequestDelete} disabled={busy}>
                <Trash2 className="size-3.5" />
              </CardIconBtn>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function CardIconBtn({
  title,
  danger,
  onClick,
  disabled = false,
  children,
}: {
  title: string;
  danger?: boolean;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={
        danger
          ? "flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-40"
          : "flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
      }
    >
      {children}
    </button>
  );
}
