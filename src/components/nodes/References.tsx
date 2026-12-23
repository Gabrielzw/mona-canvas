import { Thumbnail } from "@/components/common/Thumbnail";
import { ImagePlus, Link2, Music2, Plus, Scan, Upload, Video, X } from "lucide-react";
import { Popover } from "radix-ui";
import { attachReference } from "@/lib/import-media";
import { pickMediaFiles } from "@/lib/ipc";
import { getPortDef, validateConnection } from "@/lib/ports";
import type { VideoReference } from "@/lib/video-references";
import { ReferenceThumb } from "./ReferenceMatcher";
import { useCanvasStore } from "@/stores/canvas";
import { useTasks } from "@/stores/tasks";
import type { MonaEdge, PortDef } from "@/types/canvas";

// Only traverse the graph for candidate validation while the picker is open.
function ReferenceSources({ id, port }: { id: string; port: PortDef }) {
  const nodes = useCanvasStore(s => s.nodes);
  const edges = useCanvasStore(s => s.edges);
  const candidates = nodes.filter(n => getPortDef(n.type, "out", "output")?.type === port.type &&
    validateConnection(nodes, n.id, "out", id, port.id, edges).valid);
  if (!candidates.length) return <p className="px-3 py-1 text-xs text-muted-foreground">暂无可连接的素材</p>;
  return candidates.map(n =>
      <Popover.Close key={n.id} className="node-choice" onClick={() => useCanvasStore.getState().onConnect({
        source: n.id, sourceHandle: "out", target: id, targetHandle: port.id,
      })}>
        <span className="truncate">{n.data.title}</span>
      </Popover.Close>);
}

function UploadReference({ id, port, multi }: { id: string; port: PortDef; multi: boolean }) {
  const state = useCanvasStore.getState;
  const upload = async () => {
    const { projectId, showToast } = state();
    if (!projectId || port.type === "any" || port.type === "text") return;
    try {
      const paths = await pickMediaFiles(port.type, multi);
      if (paths.length) await attachReference(projectId, id, port, paths);
    } catch (error) { showToast(String(error)); }
  };
  return <Popover.Close className="node-choice" onClick={upload}><Upload size={15} />上传{port.label}</Popover.Close>;
}

function ReferencePicker({ id, port }: { id: string; port: PortDef }) {
  return <Popover.Root>
    <Popover.Trigger className="reference-slot" title={`添加${port.label}`}><ImagePlus size={16} />{port.label}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content side="top" align="start" collisionPadding={14} sideOffset={8} className="node-popover nowheel w-60">
        <UploadReference id={id} port={port} multi={false} />
        <ReferenceSources id={id} port={port} />
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

export function VideoReferences({ id, slots, refs }: { id: string; slots: PortDef[]; refs: VideoReference[] }) {
  return <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
    {!!slots.length && <Popover.Root>
      <Popover.Trigger className="reference-slot w-11 justify-center" title="从画布选择参考素材"><Scan size={16} /></Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="start" sideOffset={8} collisionPadding={12} className="node-popover nowheel w-60">
          {slots.map(port => <div key={port.id} className="mb-2">
            <p className="px-3 text-xs text-muted-foreground">{port.label}</p>
            <ReferenceSources id={id} port={port} />
          </div>)}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>}
    {refs.map(item => <button key={item.edge.id} className="group/ref relative grid size-11 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-lg bg-accent"
      title={`断开${item.label} · ${item.name}`} onClick={() => useCanvasStore.getState().disconnect(item.edge.id)}>
      <ReferenceThumb item={item} />
      {item.kind === "video" && <Video size={12} className="absolute top-0 left-0 rounded-full bg-media text-media-foreground" />}
      {!!item.duration && <span className="absolute bottom-0 left-0 rounded-full bg-media/80 px-1 font-mono text-[9px] text-media-foreground tabular-nums">{item.duration.toFixed(1)}s</span>}
      <span className="absolute right-0 bottom-0 rounded-full bg-media p-0.5 text-media-foreground"><Link2 size={10} /></span>
      <span className="absolute inset-0 hidden place-items-center bg-media/60 text-media-foreground group-hover/ref:grid group-focus-visible/ref:grid"><X size={16} /></span>
    </button>)}
    {!!slots.length && <Popover.Root>
      <Popover.Trigger className="reference-slot w-11 justify-center" title="上传参考素材"><Plus size={16} /></Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="top" align="start" sideOffset={8} collisionPadding={12} className="node-popover nowheel w-48">
          {slots.map(port => <UploadReference key={port.id} id={id} port={port} multi />)}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>}
  </div>;
}

export function References({ id, slots, incoming }: { id: string; slots: PortDef[]; incoming: MonaEdge[] }) {
  const nodes = useCanvasStore(s => s.nodes);
  const outputs = useTasks(s => s.activeOutputByNodeId);
  if (!slots.length && !incoming.length) return null;
  const target = nodes.find(n => n.id === id);
  return <div className="flex max-h-28 shrink-0 flex-wrap items-center gap-2 overflow-auto pb-2">
    {slots.filter(p => !incoming.some(e => e.targetHandle === p.id)).map(port =>
      <ReferencePicker key={port.id} id={id} port={port} />)}
    {incoming.map(edge => {
      const source = nodes.find(n => n.id === edge.source);
      const port = getPortDef(target?.type, edge.targetHandle, "input");
      const kind = port?.type;
      const label = port?.label;
      const thumb = source?.type === "imageInput" || source?.type === "videoInput" ? source.data.thumbPath : outputs.get(edge.source)?.thumbPath;
      return <button key={edge.id} className="reference-slot" title={`断开${label} · ${source?.data.title}`}
        onClick={() => useCanvasStore.getState().disconnect(edge.id)}>
        {kind === "audio" && <Music2 size={16} />}
        {thumb && <Thumbnail className="size-8 rounded-lg object-cover" path={thumb} alt={label} />}
        <span className="max-w-28 truncate">{label} · {source?.data.title}</span><X size={12} />
      </button>;
    })}
  </div>;
}
