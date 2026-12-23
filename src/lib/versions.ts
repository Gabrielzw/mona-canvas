import type { XYPosition } from "@xyflow/react";
import type { Output } from "./ai";
import { bounds } from "./canvas-geometry";
import { createMediaNode, createNode } from "./node-factory";
import { planConnection } from "./ports";
import { useCanvasStore } from "@/stores/canvas";
import type { Preview } from "@/stores/preview";
import type { ImportedMedia, MonaNode, MonaEdge, Storyboard } from "@/types/canvas";

export function previewOf(o: Output, kind: Preview["kind"], title: string): Preview {
  return { nodeId: o.nodeId, outputId: o.id, kind, title, assetId: o.assetId ?? o.id, filePath: o.filePath };
}

export function restoreParams(o: Output) {
  const state = useCanvasStore.getState();
  const node = state.nodes.find(n => n.id === o.nodeId);
  const p = o.params;
  const frame = p.frame;
  if (!node) return;
  const patch = frame ? typeof frame === "object" ? { mode: "at", seconds: String(frame.At) }
    : { mode: frame.toLowerCase() }
    : { providerId:p.providerId??"primary", model: o.model, prompt: p.template ?? o.prompt,
      ...(node.type === "llm" ? { temperature: String(p.temperature ?? 0.7) } : { size: p.size ?? "" }),
      ...(node.type === "image" ? { count: p.count ?? 1 } : {}),
      ...(node.type === "video" ? { duration: String(p.duration ?? 5), promptBindings: p.promptBindings ?? undefined } : {}) };
  state.updateNodeData(o.nodeId, patch, { recordHistory: true });
  state.showToast("已恢复编辑参数，未运行任务");
}

export function versionImpact(output: Output, nodes: MonaNode[], edges: MonaEdge[], board?: Storyboard) {
  const related = new Set(output.active ? edges.filter(e => e.source === output.nodeId).map(e => e.target) : []);
  const asset = output.assetId ?? output.id;
  return [
    ...nodes.filter(n => related.has(n.id) || n.data.assetId === asset || n.data.filePath === output.filePath)
      .map(n => `节点「${n.data.title}」`),
    ...(board?.shots.flatMap((s,i) => s.assetId === asset ? [`分镜 ${i+1}`] : []) ?? []),
  ];
}

export function imageAsset(item: Preview, thumb?: string | null): ImportedMedia {
  return { assetId: item.assetId, filePath: item.filePath, thumbPath: thumb ?? null, kind: "image",
    name: item.title, width: null, height: null, sizeBytes: 0 };
}

export function placeImages(id: string, images: ImportedMedia[], reference = false, point?: XYPosition) {
  const state = useCanvasStore.getState();
  const anchor = state.nodes.find(n => n.id === id);
  if (!anchor || !images.length) return;
  const box = bounds(anchor);
  const origin = point ?? { x: box.x + box.width + 96, y: box.y };
  const nodes = images.map((asset,i) => createMediaNode(asset, {
    x: origin.x + i % 4 * 270, y: origin.y + Math.floor(i / 4) * 530,
  }));
  if (!reference) return state.addNodes(nodes);
  const input = nodes[0];
  const target = createNode("image", { x: origin.x + 300, y: origin.y });
  const link = { source: input.id, target: target.id, sourceHandle: "out", targetHandle: "reference" };
  const check = planConnection([input,target], [], link);
  if (!check.valid) return state.showToast(check.reason ?? "无法连接参考图");
  state.insertWorkflow({ nodes: [input,target], edges: [{ ...link, id: `e_${input.id}_${target.id}`, type: "typed", data: { portType: check.portType } }] });
  state.selectNode(target.id);
}

export function frameIndex(times: number[], time: number) {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= time + 0.00001) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}
