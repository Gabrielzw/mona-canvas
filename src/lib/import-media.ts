import type { XYPosition } from "@xyflow/react";
import { importProjectMedia } from "@/lib/ipc";
import { createMediaNode } from "@/lib/node-factory";
import { sharedInput } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";
import type { MediaKind, MonaNode, PortDef } from "@/types/canvas";

type Target = { id: string; kind: MediaKind };
const pending = new Set<Promise<void>>();
const replacements = new Map<string, symbol>();

// Closing or leaving the canvas must include batches started during the last write.
export async function flushCanvasWithImports(): Promise<boolean> {
  do {
    while (pending.size) await Promise.allSettled([...pending]);
    if (!(await useCanvasStore.getState().saveNow())) return false;
  } while (pending.size);
  return true;
}

export function track(task: Promise<void>) {
  pending.add(task);
  return task.finally(() => pending.delete(task));
}

async function importBatch(projectId: string, paths: string[], origin: XYPosition, target?: Target) {
  const state = useCanvasStore.getState;
  if (state().projectId !== projectId) return;
  const created: MonaNode[] = [];
  const failures: string[] = [];
  let replaced = false;
  for (const [i, path] of paths.entries()) {
    if (state().projectId !== projectId) return;
    const slot = i === 0 ? target : undefined;
    const ticket = Symbol();
    const original = slot && state().nodes.find((n) => n.id === slot.id);
    if (slot) {
      if (!original || (original.type !== `${slot.kind}Input` && original.type !== slot.kind)) return;
      replacements.set(slot.id, ticket);
    }
    try {
      const media = await importProjectMedia(projectId, path, slot?.kind);
      if (state().projectId !== projectId) return;
      const node = createMediaNode(media, {
        x: origin.x + (target ? 360 : 0) + created.length * 40,
        y: origin.y + created.length * 32,
      });
      if (slot) {
        const current = state().nodes.find((n) => n.id === slot.id);
        if (replacements.get(slot.id) !== ticket || !current || current.type !== original?.type ||
            current.data.assetId !== original?.data.assetId) continue;
        if (current.type === slot.kind && (current.data.prompt || state().edges.some(e => e.target === current.id))) {
          created.push(node);
        } else {
          state().setMediaNode(slot.id, node);
          replaced = true;
        }
      } else created.push(node);
    } catch (err) {
      failures.push(String(err));
    } finally {
      if (slot && replacements.get(slot.id) === ticket) replacements.delete(slot.id);
    }
  }
  if (state().projectId !== projectId) return;
  if (created.length) state().addNodes(created);
  const count = created.length + Number(replaced);
  if (failures.length) {
    state().showToast(`已导入 ${count} 个，${failures.length} 个失败：${failures[0]}`);
  } else if (count) state().showToast(`已导入 ${count} 个本地素材`);
}

export function importMediaIntoNewNodes(projectId: string, paths: string[], origin: XYPosition, target?: Target) {
  return track(importBatch(projectId, paths, origin, target));
}

export function importMediaIntoExistingNode(projectId: string, id: string, kind: Target["kind"], path: string) {
  return track(importBatch(projectId, [path], { x: 0, y: 0 }, { id, kind }));
}

export function attachReference(projectId: string, id: string, port: PortDef | undefined, paths: string[]) {
  const kind = port?.type;
  if (kind === "text" || kind === "any") throw new Error("请选择媒体端口");
  const state = useCanvasStore.getState;
  const attach = async () => {
    for (const path of paths) {
      const target = state().nodes.find(n => n.id === id);
      if (state().projectId !== projectId || !target) return;
      if (!port && state().edges.some(e => e.target === id && (e.targetHandle === "first" || e.targetHandle === "last"))) {
        return state().showToast("请先断开首尾帧连线，再添加参考素材");
      }
      try {
        const media = await importProjectMedia(projectId, path, kind);
        if (state().projectId !== projectId) return;
        const input = port ?? sharedInput(target.type, media.kind);
        if (input) state().addConnectedNode(id, input, createMediaNode(media, { x: 0, y: 0 }));
      } catch (err) { state().showToast(String(err)); }
    }
  };
  return track(attach());
}
