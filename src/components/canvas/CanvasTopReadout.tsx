import { CheckCircle2, Loader2, AlertCircle } from "lucide-react";
import { useCanvasStore } from "@/stores/canvas";

const PORT_LEGEND = [
  { label: "text", colorClass: "bg-port-text" },
  { label: "image", colorClass: "bg-port-image" },
  { label: "video", colorClass: "bg-port-video" },
  { label: "audio", colorClass: "bg-port-audio" },
];

export function CanvasTopReadout() {
  const nodeCount = useCanvasStore((s) => s.nodes.length);
  const edgeCount = useCanvasStore((s) => s.edges.length);
  const saveStatus = useCanvasStore((s) => s.saveStatus);
  const saveError = useCanvasStore((s) => s.saveError);
  const saveNow = useCanvasStore((s) => s.saveNow);

  return (
    <div className="surface-glass pointer-events-auto absolute top-4 left-4 z-10 flex flex-wrap items-center gap-3 rounded-full px-3.5 py-1.5 text-xs text-muted-foreground">
      <span className="font-mono font-medium tabular-nums text-foreground">
        {nodeCount} 节点 · {edgeCount} 连线
      </span>
      <span className="font-mono text-[11px] opacity-70">schema v1</span>
      <div className="hidden h-3 w-px bg-border-strong lg:block" />
      <div className="hidden items-center gap-2.5 lg:flex">
        {PORT_LEGEND.map((port) => (
          <span key={port.label} className="inline-flex items-center gap-1 font-mono text-[11px]">
            <span className={`size-1.5 rounded-full ${port.colorClass}`} />
            {port.label}
          </span>
        ))}
      </div>
      <div className="h-3 w-px bg-border-strong" />
      <button
        type="button"
        onClick={() => void saveNow()}
        title={saveError || "点击立即保存 (Ctrl+S)"}
        className="inline-flex items-center gap-1 font-mono text-[11px] transition-colors hover:text-foreground"
      >
        {saveStatus === "saving" && (
          <>
            <Loader2 className="size-3 animate-spin text-warning" />
            <span>保存中</span>
          </>
        )}
        {saveStatus === "dirty" && (
          <>
            <span className="size-1.5 rounded-full bg-warning" />
            <span>待保存</span>
          </>
        )}
        {saveStatus === "saved" && (
          <>
            <CheckCircle2 className="size-3 text-success" />
            <span>已保存</span>
          </>
        )}
        {saveStatus === "error" && (
          <>
            <AlertCircle className="size-3 text-destructive" />
            <span className="text-destructive">保存失败</span>
          </>
        )}
        {saveStatus === "idle" && <span>就绪</span>}
      </button>
    </div>
  );
}
