import { useReactFlow } from "@xyflow/react";
import { Download, LayoutTemplate, LockKeyhole, Upload, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { bounds } from "@/lib/canvas-geometry";
import { CURRENT_CANVAS_SCHEMA_VERSION, deriveProjectCover, serializeCanvasJson } from "@/lib/canvas-schema";
import { track } from "@/lib/import-media";
import { isDesktopRuntime, saveProjectCanvas } from "@/lib/ipc";
import { portableGraph, templates, type TemplateSummary } from "@/lib/templates";
import { useCanvasStore } from "@/stores/canvas";
import { useProjectStore } from "@/stores/project";

async function createFromTemplate(item: TemplateSummary) {
  const projects = useProjectStore.getState();
  const project = await projects.createProject(item.name);
  try {
    const { nodes, edges } = await templates.unpack(project.id, item.id);
    const boxes = nodes.map(bounds);
    const width = Math.max(...boxes.map(b => b.x + b.width)) + 72;
    const height = Math.max(...boxes.map(b => b.y + b.height)) + 112;
    const zoom = Math.max(0.2, Math.min(1, window.innerWidth / width, (window.innerHeight - 64) / height));
    await saveProjectCanvas({
      id: project.id, canvasJson: serializeCanvasJson(nodes, edges), schemaVersion: CURRENT_CANVAS_SCHEMA_VERSION,
      viewportJson: JSON.stringify({ x: 0, y: 0, zoom }), coverPath: deriveProjectCover(nodes),
    });
  } catch (error) {
    await projects.deleteProject(project.id);
    throw error;
  }
  return project.id;
}

export function TemplateLibrary({ query = "", onOpenProject, onInsert }: {
  query?: string; onOpenProject?: (id: string) => void; onInsert?: (item: TemplateSummary) => Promise<void>;
}) {
  const [items, setItems] = useState<TemplateSummary[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const desktop = isDesktopRuntime();
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void templates.list().then(rows => { if (active) setItems(rows); }).catch(e => setError(String(e)));
    return () => { active = false; };
  }, [desktop]);
  const shown = items.filter(item => `${item.name} ${item.description}`.toLowerCase().includes(query.trim().toLowerCase()));
  async function act(item?: TemplateSummary) {
    setBusy(true); setError("");
    try {
      if (!item) {
        const added = await templates.importFile();
        if (added) {
          setItems(prev => [added, ...prev]);
          if (added.warning) setError(added.warning);
        }
      } else if (onInsert) await onInsert(item);
      else if (onOpenProject) onOpenProject(await createFromTemplate(item));
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <section className="space-y-3 text-xs">
    <div className="flex items-center gap-3">
      <h2 className="font-display text-sm font-semibold">工作流模板</h2>
      <span className="mr-auto font-mono text-[11px] text-muted-foreground">.monacanvas.json</span>
      <Button className="rounded-full" size="sm" variant="outline" disabled={!desktop || busy} onClick={() => void act()}><Upload />导入模板</Button>
    </div>
    {error && <p role="alert" className="break-all text-destructive">{error}</p>}
    {!shown.length ? <p className="rounded-2xl border border-dashed p-4 text-muted-foreground">
      {items.length ? "没有匹配的模板" : "可从文件导入模板，或在画布底部选择「模板」导出当前工作流。"}</p> :
      <div className={`grid gap-3 ${onInsert ? "" : "max-h-56 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3"}`}>
        {shown.map(item => <article key={item.id} className="flex min-w-0 flex-col gap-2 rounded-2xl border bg-card p-4">
          <h3 className="truncate font-display text-sm font-semibold" title={item.name}>{item.name}</h3>
          {item.description && <p className="break-all whitespace-pre-wrap text-muted-foreground">{item.description}</p>}
          {item.recommended && <p className="break-all whitespace-pre-wrap">推荐参数：{item.recommended}</p>}
          <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {item.count} 节点 · {item.images} 张参考图{item.missing > 0 && ` · 待补 ${item.missing} 个输入`}</span>
            <Button size="xs" className="rounded-full" disabled={busy} onClick={() => void act(item)}>
              {onInsert ? "插入画布" : "用模板新建"}</Button>
          </div>
        </article>)}
      </div>}
  </section>;
}

export function TemplateDialog({ projectId, group, empty }: { projectId: string; group?: {id:string; title:string}; empty?: boolean }) {
  const [open, setOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = useCanvasStore(s => s.nodes.some(n => n.selected));
  const hasNodes = useCanvasStore(s => s.nodes.length > 0);
  const { fitView } = useReactFlow();
  const state = useCanvasStore.getState;
  async function insert(item: TemplateSummary) {
    setBusy(true);
    try {
      await track((async () => {
        const graph = await templates.unpack(projectId, item.id, state().nodes);
        if (state().projectId !== projectId) return;
        state().insertWorkflow(graph);
        setOpen(false);
        requestAnimationFrame(() => void fitView({ nodes: graph.nodes, padding: 0.22, maxZoom: 1 }));
        state().showToast(item.missing ? `已插入模板，请补充 ${item.missing} 个媒体输入` : "已插入工作流模板");
      })());
    } finally { setBusy(false); }
  }
  async function exportFile(form: FormData) {
    setBusy(true); setError("");
    try {
      const { nodes, edges } = state();
      const info = { name: String(form.get("name")).trim(), description: String(form.get("description")), recommended: String(form.get("recommended")) };
      const payload = portableGraph(group ? nodes.map(n => ({...n,selected:n.id===group.id})) : nodes, edges, !!group || form.get("scope") === "selected", form.has("pack"), info);
      if (await templates.exportFile(projectId, payload)) {
        setOpen(false);
        state().showToast("模板已导出并保存到本地模板库");
      }
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <Dialog.Root open={open} onOpenChange={value => {
    if (busy) return;
    if (value) { setExporting(hasNodes); setError(""); }
    setOpen(value);
  }}>
    <Dialog.Trigger title={group ? "保存为模板" : "工作流模板"} className="nodrag flex h-7 items-center gap-1 rounded-full px-2 text-xs hover:bg-accent"><LayoutTemplate size={14} />{!group && (empty?"使用模板":"模板")}</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-40 bg-background/65" />
      <Dialog.Content data-canvas-dialog onClick={e => e.stopPropagation()} className="nodrag nowheel nopan surface-glass fixed top-1/2 left-1/2 z-50 max-h-[85vh] w-[520px] -translate-1/2 space-y-4 overflow-auto rounded-2xl p-5 text-xs">
        <div className="flex items-center justify-between">
          <Dialog.Title className="font-display text-base font-semibold">工作流模板</Dialog.Title>
          <Dialog.Close title="关闭" className="rounded-full p-1 hover:bg-accent"><X size={16} /></Dialog.Close>
        </div>
        <Dialog.Description className="flex items-center gap-1.5 text-muted-foreground"><LockKeyhole size={13} />
          自动移除密钥、本地路径和运行历史。音频与视频输入保留为空节点。
        </Dialog.Description>
        {!group && <div className="node-segments">
          <button disabled={busy} aria-pressed={!exporting} onClick={() => setExporting(false)}>导入与复用</button>
          <button disabled={busy || !hasNodes} aria-pressed={exporting} onClick={() => setExporting(true)}>导出模板</button>
        </div>}
        {exporting ? <form className="flex flex-col gap-3" onSubmit={e => {
          e.preventDefault(); void exportFile(new FormData(e.currentTarget));
        }}>
          {!group && <select name="scope" className="node-field" aria-label="导出范围" defaultValue={selected ? "selected" : "all"}>
            <option value="all">整张画布</option>
            <option value="selected" disabled={!selected}>选中节点及分组内成员</option>
          </select>}
          <input name="name" required maxLength={120} placeholder="模板名称" className="node-field" defaultValue={group?.title ?? useProjectStore.getState().activeProjectName ?? ""} />
          <textarea name="description" placeholder="模板说明 · 用途和使用步骤" className="node-field min-h-20" />
          <input name="recommended" placeholder="推荐参数 · 模型、画幅、时长等" className="node-field" />
          <label className="flex items-center gap-2"><input type="checkbox" name="pack" className="accent-foreground" />打包参考图（静态 PNG，共不超过 32 MB）</label>
          {error && <p role="alert" className="text-destructive">{error}</p>}
          <Button className="self-end rounded-full" size="sm" disabled={busy}><Download />{busy ? "导出中…" : "导出模板文件"}</Button>
        </form> : <TemplateLibrary onInsert={insert} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
