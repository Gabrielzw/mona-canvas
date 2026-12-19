import { ImagePlus, Upload, X } from "lucide-react";
import { Popover } from "radix-ui";
import { attachReference } from "@/lib/import-media";
import { pickMediaFiles, toAssetUrl } from "@/lib/ipc";
import { getPortDef, validateConnection } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";
import { useTasks } from "@/stores/tasks";
import type { MonaEdge, PortDef } from "@/types/canvas";

function ReferencePicker({ id, port }: { id: string; port: PortDef }) {
  const state = useCanvasStore.getState;
  const sources = useCanvasStore(s => s.nodes).filter(n => n.type === "imageInput" || n.type === "image" || n.type === "frame");
  const upload = async () => {
    const { projectId, showToast } = state();
    if (!projectId) return;
    try {
      const [path] = await pickMediaFiles("image", false);
      if (path) await attachReference(projectId, id, port, path);
    } catch (error) { showToast(String(error)); }
  };
  return <Popover.Root>
    <Popover.Trigger className="reference-slot" title={`添加${port.label}`}><ImagePlus size={16} />{port.label}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content side="top" align="start" collisionPadding={14} sideOffset={8} className="node-popover nowheel w-60">
        <Popover.Close className="node-choice" onClick={upload}><Upload size={15} />上传{port.label}</Popover.Close>
        {sources.filter(n => validateConnection(state().nodes, n.id, "out", id, port.id, state().edges).valid).map(n =>
          <Popover.Close key={n.id} className="node-choice" onClick={() => state().onConnect({ source: n.id, sourceHandle: "out", target: id, targetHandle: port.id })}>
            <span className="truncate">{n.data.title}</span>
          </Popover.Close>)}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

export function References({ id, slots, incoming }: { id: string; slots: PortDef[]; incoming: MonaEdge[] }) {
  const nodes = useCanvasStore(s => s.nodes);
  const outputs = useTasks(s => s.outputs);
  if (!slots.length && !incoming.length) return null;
  return <div className="flex shrink-0 items-center gap-2 overflow-auto pb-2">
    {incoming.map(edge => {
      const source = nodes.find(n => n.id === edge.source);
      const target = nodes.find(n => n.id === id);
      const label = getPortDef(target?.type, edge.targetHandle, "input")?.label;
      const thumb = source?.type === "imageInput" ? source.data.thumbPath : outputs.find(o => o.nodeId === edge.source && o.active)?.thumbPath;
      return <button key={edge.id} className="reference-slot" title={`断开${label} · ${source?.data.title}`}
        onClick={() => useCanvasStore.getState().disconnect(edge.id)}>
        {thumb && <img className="size-8 rounded-lg object-cover" src={toAssetUrl(thumb)} alt={label} />}
        <span className="max-w-28 truncate">{label} · {source?.data.title}</span><X size={12} />
      </button>;
    })}
    {slots.filter(p => !incoming.some(e => e.targetHandle === p.id)).map(port => <ReferencePicker key={port.id} id={id} port={port} />)}
  </div>;
}
