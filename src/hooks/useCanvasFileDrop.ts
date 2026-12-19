import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useReactFlow } from "@xyflow/react";
import { useEffect, useState } from "react";
import { attachReference, importMediaIntoNewNodes } from "@/lib/import-media";
import { isDesktopRuntime } from "@/lib/ipc";
import { useCanvasStore } from "@/stores/canvas";
import { useTasks } from "@/stores/tasks";

export function useCanvasFileDrop() {
  const { screenToFlowPosition } = useReactFlow();
  const projectId = useCanvasStore((s) => s.projectId);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [imports, setImports] = useState(0);

  useEffect(() => {
    if (!isDesktopRuntime() || !projectId) return;

    let cancelled = false;
    let unlisten: (() => void) | undefined;

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (cancelled || document.querySelector("[data-template-dialog]")) return;
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setIsDraggingFiles(true);
        } else if (payload.type === "leave") {
          setIsDraggingFiles(false);
        } else if (payload.type === "drop") {
          setIsDraggingFiles(false);
          if (!payload.paths || payload.paths.length === 0) return;
          const dpr = window.devicePixelRatio || 1;
          const point = { x: payload.position.x / dpr, y: payload.position.y / dpr };
          const flowPos = screenToFlowPosition(point);
          const nodeId = document.elementFromPoint(point.x, point.y)
            ?.closest<HTMLElement>(".react-flow__node")?.dataset.id;
          const node = useCanvasStore.getState().nodes.find((item) => item.id === nodeId);
          const runtime = useTasks.getState();
          const target = node && (node.type === "imageInput" || node.type === "videoInput" || node.type === "audioInput" ||
            node.type === "image") && !node.data.filePath &&
            !runtime.outputs.some(o => o.nodeId === node.id) && !runtime.tasks.some(t => t.nodeId === node.id && !t.finishedAt)
            ? { id: node.id, kind: node.type === "audioInput" ? "audio" as const : node.type.startsWith("image") ? "image" as const : "video" as const }
            : undefined;
          setImports((n) => n + 1);
          const importing = node?.type === "video"
            ? attachReference(projectId, node.id, undefined, payload.paths)
            : importMediaIntoNewNodes(projectId, payload.paths, flowPos, target);
          void importing.finally(() => setImports((n) => n - 1));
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

  return { isDraggingFiles, isImportingFiles: imports > 0 };
}
