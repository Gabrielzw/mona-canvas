import { ArrowLeft, Hand, MousePointer2, Plus, Workflow } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useSettingsStore } from "@/stores/settings";

const PORT_LEGEND = [
  { label: "text", colorClass: "bg-port-text" },
  { label: "image", colorClass: "bg-port-image" },
  { label: "video", colorClass: "bg-port-video" },
  { label: "audio", colorClass: "bg-port-audio" },
];

export function CanvasPage() {
  const setActiveView = useSettingsStore((s) => s.setActiveView);

  return (
    <div className="canvas-dot-grid relative flex h-full w-full items-center justify-center overflow-hidden">
      {/* Top-left floating readout (glass strictly on fixed chrome) */}
      <div className="surface-glass absolute top-4 left-4 flex flex-wrap items-center gap-3 rounded-full px-3.5 py-1.5 text-xs text-muted-foreground">
        <span className="font-mono font-medium tabular-nums text-foreground">
          0 节点 · 0 连线
        </span>
        <span className="font-mono text-[11px] opacity-70">schema v1</span>
        <div className="h-3 w-px bg-border-strong" />
        <div className="flex items-center gap-2.5">
          {PORT_LEGEND.map((port) => (
            <span key={port.label} className="inline-flex items-center gap-1 font-mono text-[11px]">
              <span className={`size-1.5 rounded-full ${port.colorClass}`} />
              {port.label}
            </span>
          ))}
        </div>
      </div>

      {/* Empty canvas placeholder */}
      <div className="flex max-w-md flex-col items-center gap-4 rounded-3xl border border-border-strong bg-card p-8 text-center">
        <div className="flex size-12 items-center justify-center rounded-2xl border border-border-strong bg-muted text-foreground">
          <Workflow className="size-5" />
        </div>
        <div className="space-y-1.5">
          <Badge variant="outline" className="rounded-full font-mono text-[10px]">
            PHASE 1
          </Badge>
          <h2 className="font-display text-lg font-semibold text-foreground">
            无限画布工作区已就位
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            当前为 Phase 0 基础布局占位。下一步将在 Phase 1 接入{" "}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
              @xyflow/react
            </code>
            ，实现平移缩放、小地图、强类型端口连线、基础节点、本地拖拽导入与 Undo/Redo。
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="rounded-full"
          onClick={() => setActiveView("projects")}
        >
          <ArrowLeft className="size-3.5" />
          返回项目页
        </Button>
      </div>

      {/* Bottom floating dock preview */}
      <div className="surface-glass absolute bottom-5 flex items-center gap-1 rounded-full px-2 py-1.5">
        <Button variant="secondary" size="icon-sm" className="rounded-full" disabled aria-label="选择工具">
          <MousePointer2 className="size-3.5" />
        </Button>
        <Button variant="ghost" size="icon-sm" className="rounded-full" disabled aria-label="抓手平移">
          <Hand className="size-3.5" />
        </Button>
        <div className="mx-1 h-4 w-px bg-border-strong" />
        <Button variant="default" size="sm" className="rounded-full px-3 text-xs" disabled>
          <Plus className="size-3.5" />
          添加节点
        </Button>
      </div>
    </div>
  );
}
