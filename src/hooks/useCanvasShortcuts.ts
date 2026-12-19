import { useReactFlow } from "@xyflow/react";
import { useEffect, useRef } from "react";
import { useCanvasStore, type InteractionMode } from "@/stores/canvas";
import { runNode } from "@/stores/tasks";
import { usePreferences } from "@/stores/preview";

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

export function useCanvasShortcuts() {
  const { fitView } = useReactFlow();
  const prevModeBeforeSpace = useRef<InteractionMode | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector("[data-canvas-dialog]") || (e.target instanceof Element && e.target.closest(".node-popover"))) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      // Always allow Ctrl+S to flush save immediately.
      if (mod && key === "s") {
        e.preventDefault();
        const active = document.activeElement;
        if (active instanceof HTMLElement && isEditableElement(active)) {
          active.blur();
        }
        void useCanvasStore.getState().saveNow();
        return;
      }

      if (mod && key === "enter" && !e.isComposing && !e.repeat && usePreferences.getState().generateShortcut) {
        e.preventDefault();
        const store = useCanvasStore.getState();
        const focused = e.target instanceof Element ? e.target.closest(".react-flow__node")?.getAttribute("data-id") : null;
        const selected = store.nodes.filter((n) => focused ? n.id === focused : n.selected);
        if (selected.length === 1) void runNode(selected[0].id, e.shiftKey);
        else store.showToast("请选中一个生成节点");
        return;
      }
      if (isEditableElement(e.target)) return;

      const store = useCanvasStore.getState();

      if (mod && key === "z" && !e.shiftKey) {
        e.preventDefault();
        store.undo();
        return;
      }
      if ((mod && key === "y") || (mod && key === "z" && e.shiftKey)) {
        e.preventDefault();
        store.redo();
        return;
      }
      if (mod && key === "c") {
        e.preventDefault();
        store.copySelected();
        return;
      }
      if (mod && key === "v") {
        e.preventDefault();
        store.pasteClipboard();
        return;
      }
      if (mod && key === "d") {
        e.preventDefault();
        store.duplicateSelected();
        return;
      }
      if (mod && key === "a") {
        e.preventDefault();
        useCanvasStore.getState().selectAll();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        store.clearSelection();
        store.setInteractionMode("select");
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        store.deleteSelected();
        return;
      }
      if (!usePreferences.getState().toolShortcuts) return;
      if (!mod && !e.altKey && key === "v") {
        store.setInteractionMode("select");
        return;
      }
      if (!mod && !e.altKey && key === "h") {
        store.setInteractionMode("pan");
        return;
      }
      if (e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && key === "f") {
        e.preventDefault();
        void fitView({ padding: 0.2, duration: 220 });
        return;
      }
      if (e.code === "Space" && !e.repeat) {
        e.preventDefault();
        if (prevModeBeforeSpace.current === null) {
          prevModeBeforeSpace.current = store.interactionMode;
          store.setInteractionMode("pan");
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space" && prevModeBeforeSpace.current !== null) {
        useCanvasStore.getState().setInteractionMode(prevModeBeforeSpace.current);
        prevModeBeforeSpace.current = null;
      }
    };

    const onBlur = () => {
      if (prevModeBeforeSpace.current !== null) {
        useCanvasStore.getState().setInteractionMode(prevModeBeforeSpace.current);
        prevModeBeforeSpace.current = null;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [fitView]);
}
