import { useReactFlow } from "@xyflow/react";
import { BookmarkPlus, Group, LayoutGrid, Search, X } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { bounds, type Layout } from "@/lib/canvas-geometry";
import { currentBatch, type Task } from "@/lib/ai";
import { useCanvasStore } from "@/stores/canvas";
import { useTasks } from "@/stores/tasks";

const modes: Layout[] = ["横排", "竖排", "网格", "水平等距", "垂直等距", "避让重叠"];

export function CanvasTools() {
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState(false);
  const selected = useCanvasStore((s) => s.nodes.some((n) => n.selected));
  const state = useCanvasStore.getState;
  const { fitView } = useReactFlow();
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.isComposing || document.querySelector("[data-canvas-dialog]")) return;
      if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        setOpen(true);
      }
      if (e.key.toLowerCase() === "g" && !(e.target instanceof Element && e.target.closest("input,textarea,[contenteditable=true]"))) {
        e.preventDefault();
        state().groupSelection();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [state]);
  return (
    <>
      <Popover.Root
        onOpenChange={(v) => {
          if (v) setSelection(selected);
        }}
      >
        <Popover.Trigger className="version-action" title="整理画布与分组">
          <LayoutGrid size={14} />
          整理
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content className="node-popover w-56 space-y-2" side="top" sideOffset={12}>
            <div className="node-segments">
              <button aria-pressed={!selection} onClick={() => setSelection(false)}>
                整张画布
              </button>
              <button
                disabled={!selected}
                className="disabled:opacity-40"
                aria-pressed={selection}
                onClick={() => setSelection(true)}
              >
                选区
              </button>
            </div>
            <div className="grid grid-cols-2">
              {modes.map((mode) => (
                <Popover.Close
                  key={mode}
                  className="node-choice"
                  onClick={() => {
                    state().arrange(mode, selection);
                    const nodes = state().nodes.filter((n) => !selection || n.selected);
                    requestAnimationFrame(() => void fitView({ nodes, padding: 0.22, maxZoom: 1 }));
                  }}
                >
                  {mode}
                </Popover.Close>
              ))}
            </div>
            <Popover.Close
              className="node-choice disabled:opacity-40"
              disabled={!selected}
              onClick={() => state().groupSelection()}
            >
              <Group size={14} />
              选区成组 · Ctrl+G
            </Popover.Close>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger className="version-action" title="搜索节点与书签 (Ctrl+F)">
          <Search size={15} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content data-canvas-dialog className="node-popover w-80" side="top" sideOffset={12}>
            <Finder close={() => setOpen(false)} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </>
  );
}

function Finder({ close }: { close: () => void }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("全部");
  const [name, setName] = useState("");
  const { getViewport, setViewport, setCenter } = useReactFlow();
  const { nodes, bookmarks, setBookmarks, selectNode, updateNodeData } = useCanvasStore(
    useShallow((s) => ({
      nodes: s.nodes,
      bookmarks: s.bookmarks,
      setBookmarks: s.setBookmarks,
      selectNode: s.selectNode,
      updateNodeData: s.updateNodeData,
    })),
  );
  const tasks = useTasks((s) => s.tasks);
  const byNode = new Map<string, Task[]>();
  for (const task of tasks) {
    if (!byNode.has(task.nodeId)) byNode.set(task.nodeId, []);
    byNode.get(task.nodeId)!.push(task);
  }
  const matches = nodes.flatMap((n) => {
    const text = String(n.data.prompt ?? n.data.text ?? "");
    if (!`${n.data.title} ${text}`.toLowerCase().includes(query.trim().toLowerCase())) return [];
    const history = byNode.get(n.id);
    const current = history ? currentBatch(history, history[0]) : [];
    const running = current.some((t) => !t.finishedAt);
    const failed = current.some((t) => t.status === "failed");
    if ((filter === "运行中" && !running) || (filter === "失败" && !failed)) return [];
    return [{ n, text, status: [running && "运行中", failed && "失败"].filter(Boolean).join(" · ") }];
  });
  const jump = (node: (typeof nodes)[number]) => {
    for (const g of nodes)
      if (g.type === "group" && g.data.collapsed && g.data.members?.includes(node.id))
        updateNodeData(g.id, { collapsed: false }, { recordHistory: true });
    const b = bounds(node);
    selectNode(node.id);
    void setCenter(b.x + b.width / 2, b.y + b.height / 2, { zoom: 1 });
    close();
  };
  return (
    <div className="space-y-2 text-xs">
      <input
        autoFocus
        placeholder="搜索节点名称、提示词"
        className="node-field w-full"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && matches.length) jump(matches[0].n);
        }}
      />
      <div className="node-segments">
        {["全部", "运行中", "失败"].map((key) => (
          <button key={key} aria-pressed={key === filter} onClick={() => setFilter(key)}>
            {key}
          </button>
        ))}
      </div>
      <div className="max-h-52 overflow-auto">
        {matches.map(({ n, text, status }) => (
          <button key={n.id} className="node-choice" onClick={() => jump(n)}>
            <div className="min-w-0 text-left">
              <div className="truncate">{n.data.title}</div>
              <div className="truncate text-xs text-muted-foreground">{text}</div>
            </div>
            <span className="ml-auto shrink-0">{status}</span>
          </button>
        ))}
        {!matches.length && <p className="p-2 text-muted-foreground">未找到符合条件的节点</p>}
      </div>
      <form
        className="flex gap-2 border-t pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) {
            setBookmarks([...bookmarks, { ...getViewport(), name: name.trim() }]);
            setName("");
          }
        }}
      >
        <input
          className="node-field min-w-0 flex-1"
          placeholder="当前区域的书签名称"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="version-action" disabled={!name.trim()} title="添加书签">
          <BookmarkPlus size={14} />
          保存
        </button>
      </form>
      {bookmarks.map(({ name, x, y, zoom }, i) => (
        <div key={i} className="flex items-center">
          <button
            className="node-choice min-w-0 flex-1"
            onClick={() => {
              void setViewport({ x, y, zoom });
              close();
            }}
          >
            <span className="truncate">{name}</span>
          </button>
          <button
            className="version-action"
            title="删除书签"
            onClick={() => setBookmarks(bookmarks.filter((_, j) => i !== j))}
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
