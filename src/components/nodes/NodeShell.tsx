import { Handle, Position, useConnection } from "@xyflow/react";
import { LockKeyhole, LockKeyholeOpen, Pencil, Plus, Trash2 } from "lucide-react";
import { toggleLock, useTasks } from "@/stores/tasks";
import { stateLabels } from "@/lib/ai";
import { Popover } from "radix-ui";
import { useRef, useState, type ReactNode } from "react";
import { catalog, nodeIcons, NodeChoices } from "./NodeChoices";
import { nodeLabels } from "@/lib/node-factory";
import { arePortsCompatible, getPortDef, handleOffset, isReference, NODE_PORTS, sharedInput } from "@/lib/ports";
import { useCanvasStore } from "@/stores/canvas";
import type { MonaNodeType, PortDef } from "@/types/canvas";

interface ShellProps {
  id: string;
  type: MonaNodeType;
  title: string;
  selected: boolean;
  children: ReactNode;
  status?: ReactNode;
}

export function NodeHeading({ id, type, title, status }: Pick<ShellProps, "id" | "type" | "title" | "status">) {
  const [editing, setEditing] = useState(false);
  const Icon = nodeIcons[type];
  const store = useCanvasStore.getState;
  return <div className="node-heading group-header">
    <Icon className="size-3 shrink-0" />
    {editing ? <input autoFocus aria-label="节点标题" value={title} className="nodrag min-w-0 flex-1 rounded-lg bg-card px-1 outline-none"
      onFocus={e => { store().beginNodeEdit(id); e.target.select(); }}
      onChange={e => store().updateNodeData(id, { title: e.target.value })}
      onKeyDown={e => { if (!e.nativeEvent.isComposing && e.key === "Enter") e.currentTarget.blur(); }}
      onBlur={() => {
        if (!title.trim()) store().updateNodeData(id, { title: nodeLabels[type] });
        store().commitNodeEdit(id);
        setEditing(false);
      }} /> : <>
      <span className="truncate" onDoubleClick={e => { e.stopPropagation(); setEditing(true); }}>{title || nodeLabels[type]}</span>
      <button className="nodrag heading-action" title="重命名" onClick={() => setEditing(true)}><Pencil size={11} /></button>
    </>}
    <div className="ml-auto flex shrink-0 items-center gap-1 font-sans text-[10px] font-normal text-muted-foreground">{status}</div>
    <button className="nodrag heading-action hover:text-destructive" title="删除节点" onClick={e => {
      e.stopPropagation(); store().deleteNodeById(id);
    }}><Trash2 size={12} /></button>
  </div>;
}

function Ports({ id, type }: Pick<ShellProps, "id" | "type">) {
  const ports = NODE_PORTS[type];
  const inputs = ports.filter(p => p.direction === "input");
  const [menu, setMenu] = useState<PortDef>();
  const down = useRef([0, 0]);
  const from = useConnection(c => c.fromHandle && c.fromNode ? {
    id: c.fromNode.id, type: c.fromNode.type,
    port: getPortDef(c.fromNode.type, c.fromHandle.id, c.fromHandle.type === "source" ? "output" : "input"),
  } : null);
  const inputMenu = menu?.direction === "input";
  const choices = catalog.filter(item => menu && NODE_PORTS[item.type].some(p =>
    p.direction !== menu.direction && arePortsCompatible(p.type, menu.type)));
  return <>
    {ports.map(port => {
      const input = port.direction === "input";
      const activePort = port.id === "in" ? sharedInput(type, from?.port?.type) ?? port : port;
      const reverseReference = !input && from?.port?.id === "in" && from.type === "video" && sharedInput("video", port.type);
      const compatible = from?.port && from.id !== id && from.port.direction !== port.direction &&
        arePortsCompatible(reverseReference ? reverseReference.type : from.port.type, activePort.type);
      const offset = handleOffset(port.id);
      return <Handle key={port.id} id={port.id} type={input ? "target" : "source"}
        position={input ? Position.Left : Position.Right} style={{ top: `calc(50% + ${offset}px)` }}
        className="nodrag" data-extra={offset !== 0} data-active={!!compatible || !!menu && input === inputMenu && !offset}
        data-reference={isReference(port.id)}
        title={`拖动连线或点击添加节点 · ${port.label}`}
        onMouseDown={e => { down.current = [e.clientX, e.clientY]; setMenu(undefined); }}
        onClick={e => {
          e.stopPropagation();
          if (Math.hypot(e.clientX - down.current[0], e.clientY - down.current[1]) <= 4) setMenu(port);
        }}>
        <Plus size={12} className="pointer-events-none" />
        {compatible && input && inputs.length > 1 && <span className="pointer-events-none absolute right-full mr-1 whitespace-nowrap rounded-full bg-card px-2 py-1 text-[10px]">{activePort.label}</span>}
      </Handle>;
    })}
    {menu && <Popover.Root open onOpenChange={open => { if (!open) setMenu(undefined); }}>
      <Popover.Anchor className={`pointer-events-none absolute top-1/2 ${inputMenu ? "-left-5" : "-right-5"}`} />
      <Popover.Portal>
        <Popover.Content side={inputMenu ? "left" : "right"} align="start" sideOffset={78} collisionPadding={14}
          className="node-popover nodrag nowheel w-[280px]" onClick={e => e.stopPropagation()} onCloseAutoFocus={e => e.preventDefault()}>
          <div className="mb-2 px-2 text-muted-foreground">添加节点</div>
          {inputMenu && inputs.length > 1 && <div className={`node-segments mb-2 ${inputs.length > 3 ? "flex-wrap *:basis-1/3" : ""}`}>
            {inputs.map(p => <button key={p.id} aria-pressed={p.id === menu.id} onClick={() => setMenu(p)}>{p.label}</button>)}
          </div>}
          <NodeChoices choices={choices} onChoose={kind => {
            useCanvasStore.getState().addConnectedNode(id, menu, kind);
            setMenu(undefined);
          }} />
          {!choices.length && <p className="p-2 text-xs text-muted-foreground">暂无可接收视频的下游节点</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>}
  </>;
}

function OutputLock({ id }: { id: string }) {
  const output = useTasks(s => s.activeOutputByNodeId.get(id));
  const state = useTasks(s => s.workflow?.states[id]);
  if (!output) return null;
  const locked = !!output.params.locked;
  const Icon = locked ? LockKeyhole : LockKeyholeOpen;
  return <button className={`nodrag flex shrink-0 items-center gap-1 rounded-full px-2 py-1 hover:bg-accent ${
    locked ? "bg-accent text-foreground" : state && state !== "fresh" ? "text-warning" : "text-muted-foreground"}`}
    aria-pressed={locked} title={locked ? "解锁当前版本" : "锁定当前版本，批量运行时跳过"}
    onClick={() => void toggleLock(output)}>
    <Icon size={12}/>{locked ? "已锁定" : state && state !== "locked" && state !== "empty" ? stateLabels[state] : ""}
  </button>;
}

export function NodeShell({ id, type, title, selected, status, children }: ShellProps) {
  return <div className="canvas-node" data-selected={selected}>
    <NodeHeading id={id} type={type} title={title} status={<>{status}
      {["llm", "image", "video", "frame"].includes(type) && <OutputLock id={id}/>}
    </>} />
    {children}
    {!!NODE_PORTS[type].length && <Ports id={id} type={type} />}
  </div>;
}
