import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useReactFlow } from "@xyflow/react";
import { useEffect, useState } from "react";
import { importMediaIntoNewNodes } from "@/lib/import-media";
import { isDesktopRuntime } from "@/lib/ipc";
import { useCanvasStore } from "@/stores/canvas";

export function useCanvasFileDrop() {
  const { screenToFlowPosition } = useReactFlow();
  const projectId = useCanvasStore((s) => s.projectId);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);

  useEffect(() => {
    if (!isDesktopRuntime() || !projectId) return;

    let cancelled = false;
    let unlisten: (() => void) | undefined;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (cancelled) return;
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setIsDraggingFiles(true);
        } else if (payload.type === "leave") {
          setIsDraggingFiles(false);
        } else if (payload.type === "drop") {
          setIsDraggingFiles(false);
          if (!payload.paths || payload.paths.length === 0) return;
          const dpr = window.devicePixelRatio || 1;
          const flowPos = screenToFlowPosition({
            x: payload.position.x / dpr,
            y: payload.position.y / dpr,
          });
          void importMediaIntoNewNodes(projectId, payload.paths, flowPos).then(
            (count) => {
              if (count > 0) {
                useCanvasStore.getState().showToast(`已导入 ${count} 个本地素材节点`);
              }
            },
          );
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      });

    return () => {
      cancelled = true;
      unlisten?.();
      setIsDraggingFiles(false);
    };
  }, [projectId, screenToFlowPosition]);

  return { isDraggingFiles };
}
