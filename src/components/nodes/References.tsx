import { Thumbnail } from "@/components/common/Thumbnail";
import { ImagePlus, Music2, Upload, Video, X } from "lucide-react";
import { Popover } from "radix-ui";
import { attachReference } from "@/lib/import-media";
import { pickMediaFiles } from "@/lib/ipc";
import { getPortDef, isReference, validateConnection } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";
import { useTasks } from "@/stores/tasks";
import type { MonaEdge, PortDef } from "@/types/canvas";

// Only traverse the graph for candidate validation while the picker is open.
function ReferenceSources({ id, port }: { id: string; port: PortDef }) {
  const nodes = useCanvasStore(s => s.nodes);
  const edges = useCanvasStore(s => s.edges);
  return nodes.filter(n => getPortDef(n.type, "out", "output")?.type === port.type &&
    validateConnection(nodes, n.id, "out", id, port.id, edges).valid).map(n =>
      <Popover.Close key={n.id} className="node-choice" onClick={() => useCanvasStore.getState().onConnect({
        source: n.id, sourceHandle: "out", target: id, targetHandle: port.id,
      })}>
        <span className="truncate">{n.data.title}</span>
      </Popover.Close>);
}

function ReferencePicker({ id, port, multi }: { id: string; port: PortDef; multi: boolean }) {
  const state = useCanvasStore.getState;
  const Icon = port.type === "audio" ? Music2 : port.type === "video" ? Video : ImagePlus;
  const upload = async () => {
    const { projectId, showToast } = state();
    if (!projectId || port.type === "any" || port.type === "text") return;
    try {
      const paths = await pickMediaFiles(port.type, multi);
      if (paths.length) await attachReference(projectId, id, port, paths);
    } catch (error) { showToast(String(error)); }
  };
  return <Popover.Root>
    <Popover.Trigger className="reference-slot" title={`添加${port.label}`}><Icon size={16} />{port.label}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content side="top" align="start" collisionPadding={14} sideOffset={8} className="node-popover nowheel w-60">
        <Popover.Close className="node-choice" onClick={upload}><Upload size={15} />上传{port.label}</Popover.Close>
        <ReferenceSources id={id} port={port} />
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

export function References({ id, slots, incoming, multi }: { id: string; slots: PortDef[]; incoming: MonaEdge[]; multi: boolean }) {
  const nodes = useCanvasStore(s => s.nodes);
  const outputs = useTasks(s => s.outputs);
  if (!slots.length && !incoming.length) return null;
  const target = nodes.find(n => n.id === id);
  const counts = { image: 0, audio: 0, video: 0 };
  return <div className="flex max-h-28 shrink-0 flex-wrap items-center gap-2 overflow-auto pb-2">
    {slots.filter(p => multi || !incoming.some(e => e.targetHandle === p.id)).map(port =>
      <ReferencePicker key={port.id} id={id} port={port} multi={multi} />)}
    {incoming.map(edge => {
      const source = nodes.find(n => n.id === edge.source);
      const port = getPortDef(target?.type, edge.targetHandle, "input");
      const kind = port?.type;
      const label = multi && isReference(port?.id) && (kind === "image" || kind === "audio" || kind === "video")
        ? `@${{ image: "Image", audio: "Audio", video: "Video" }[kind]}${++counts[kind]}` : port?.label;
      const thumb = source?.type === "imageInput" || source?.type === "videoInput" ? source.data.thumbPath : outputs.find(o => o.nodeId === edge.source && o.active)?.thumbPath;
      return <button key={edge.id} className="reference-slot" title={`断开${label} · ${source?.data.title}`}
        onClick={() => useCanvasStore.getState().disconnect(edge.id)}>
        {kind === "audio" && <Music2 size={16} />}
        {thumb && <Thumbnail className="size-8 rounded-lg object-cover" path={thumb} alt={label} />}
        <span className="max-w-28 truncate">{label} · {source?.data.title}</span><X size={12} />
      </button>;
    })}
  </div>;
}
