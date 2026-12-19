import { Thumbnail } from "@/components/common/Thumbnail";
import { useReactFlow } from "@xyflow/react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { cropFrame, editedNodes, editImages, type Edit, type Point } from "@/lib/image-edit";
import { track } from "@/lib/import-media";
import { toAssetUrl } from "@/lib/ipc";
import { library, type Asset } from "@/lib/library";
import { useCanvasStore } from "@/stores/canvas";
import { comparePictures, useEditor, type Preview } from "@/stores/preview";

const modes = ["裁剪", "拼接", "切割", "背景移除", "图片对比"] as const;
const close = () => useEditor.setState({ image: undefined });
const clamp = (n: number, min = 0, max = 1) => Math.max(min, Math.min(n, max));

export function ImageEditor({ projectId }: { projectId: string }) {
  const image = useEditor((s) => s.image);
  useEffect(() => close, [projectId]);
  return image ? <Editor key={image.assetId} image={image} projectId={projectId} /> : null;
}

function Editor({ image, projectId }: { image: Preview; projectId: string }) {
  const [mode, setMode] = useState<(typeof modes)[number]>("裁剪");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [format, setFormat] = useState(0);
  const [scale, setScale] = useState(0.85);
  const [center, setCenter] = useState<Point>([0.5, 0.5]);
  const [lines, setLines] = useState({ x: [0.5], y: [0.5] });
  const [seed, setSeed] = useState<Point>([0.02, 0.02]);
  const [points, setPoints] = useState<Point[]>([]);
  const [outline, setOutline] = useState(false);
  const [tolerance, setTolerance] = useState(36);
  const [vertical, setVertical] = useState(false);
  const [gap, setGap] = useState(16);
  const [color, setColor] = useState("#ffffff");
  const [transparent, setTransparent] = useState(false);
  const [libraryImages, setLibraryImages] = useState<Asset[]>([]);
  const [ids, setIds] = useState([image.assetId]);
  const [search, setSearch] = useState("");
  const { fitView } = useReactFlow();
  const state = useCanvasStore.getState;
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    start: Point;
    center: Point;
    axis?: "x" | "y";
    index?: number;
    resize?: boolean;
    scale: number;
  } | null>(null);
  const ratio = format && size.w ? (format * size.h) / size.w : 1;
  const rect = cropFrame(ratio, scale, ...center);
  const split = mode === "切割",
    crop = mode === "裁剪",
    compare = mode === "图片对比",
    join = mode === "拼接";
  const pick = join || compare;
  const items = ids.flatMap((id) => libraryImages.find((a) => a.id === id) ?? []);
  useEffect(() => {
    if (!pick) return;
    let live = true;
    void library
      .list(projectId)
      .then((rows) => {
        if (live) setLibraryImages(rows.filter((a) => a.kind === "image" && a.filePath));
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [projectId, pick]);
  function point(event: PointerEvent): Point {
    const b = stage.current!.getBoundingClientRect();
    return [clamp((event.clientX - b.left) / b.width), clamp((event.clientY - b.top) / b.height)];
  }
  function move(event: PointerEvent) {
    const d = drag.current;
    if (!d) return;
    const p = point(event);
    if (d.axis) {
      const i = d.index!,
        a = d.axis;
      const next = [...lines[a]];
      next[i] = clamp(p[a === "x" ? 0 : 1], (next[i - 1] ?? 0) + 0.01, (next[i + 1] ?? 1) - 0.01);
      setLines({ ...lines, [a]: next });
    } else if (d.resize) {
      setScale(clamp(d.scale + ((p[0] - d.start[0]) * 2) / Math.min(1, ratio), 0.05, 1));
    } else {
      const frame = cropFrame(ratio, scale, d.center[0] + p[0] - d.start[0], d.center[1] + p[1] - d.start[1]);
      setCenter([(frame[0] + frame[2]) / 2, (frame[1] + frame[3]) / 2]);
    }
  }
  function reorder(i: number, j: number) {
    const next = [...ids];
    [next[i], next[j]] = [next[j], next[i]];
    setIds(next);
  }
  async function submit() {
    if (compare) {
      close();
      comparePictures(
        items.map((a) => ({
          assetId: a.id,
          filePath: a.filePath!,
          kind: "image",
          title: a.name,
          nodeId: image.nodeId,
        })),
      );
      return;
    }
    const edit: Edit = crop
      ? { type: "crop", rect }
      : split
        ? { type: "split", ...lines }
        : join
          ? {
              type: "join",
              vertical,
              gap,
              color: transparent
                ? [0, 0, 0, 0]
                : [
                    ...color
                      .slice(1)
                      .match(/../g)!
                      .map((c) => parseInt(c, 16)),
                    255,
                  ],
            }
          : outline
            ? { type: "outline", points }
            : { type: "remove", seed, tolerance };
    setBusy(true);
    setError("");
    try {
      const assets = await editImages(projectId, join ? ids : [image.assetId], edit);
      if (state().projectId !== projectId) return;
      const nodes = editedNodes(state().nodes, image.nodeId, assets);
      state().addNodes(nodes);
      state().selectNode(nodes[0].id);
      close();
      requestAnimationFrame(() => void fitView({ nodes, padding: 0.24, maxZoom: 1 }));
      state().showToast(`已保存 ${assets.length} 张新图片${split ? "，按阅读顺序排入分组" : ""}`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-background/70" />
        <Dialog.Content
          data-canvas-dialog
          className="fixed top-1/2 left-1/2 z-50 flex h-[min(84vh,740px)] w-[min(94vw,1040px)] -translate-1/2 flex-col gap-4 rounded-2xl border bg-card p-5 text-xs"
        >
          <header className="flex items-center gap-4">
            <Dialog.Title className="font-display text-base font-semibold">图片工具</Dialog.Title>
            <Dialog.Description className="max-w-64 truncate text-muted-foreground">{image.title}</Dialog.Description>
            <div className="node-segments ml-auto">
              {modes.map((m) => (
                <button
                  className="whitespace-nowrap px-3"
                  key={m}
                  disabled={busy}
                  aria-pressed={m === mode}
                  onClick={() => {
                    setMode(m);
                    setError("");
                    if (m === "图片对比") setIds(ids.slice(0, 2));
                  }}
                >
                  {m}
                </button>
              ))}
            </div>
            <Dialog.Close title="关闭图片工具" disabled={busy}>
              <X size={16} />
            </Dialog.Close>
          </header>
          <div className="flex min-h-0 flex-1 gap-4">
            <div className="flex min-w-0 flex-1 items-center justify-center overflow-hidden rounded-2xl bg-media p-4 select-none [container-type:size]">
              {pick ? (
                <div
                  className={`flex size-full items-center justify-center gap-2 ${join && vertical ? "flex-col" : ""}`}
                >
                  {items.map((a, i) => (
                    <div className="relative min-h-0 min-w-0 flex-1 basis-0 self-stretch" key={a.id}>
                      <Thumbnail
                        path={a.thumbPath ?? a.filePath!}
                        alt={a.name}
                        className="size-full object-contain"
                      />
                      <div className="absolute inset-x-0 bottom-2 flex flex-wrap items-center justify-center gap-1 text-media-foreground">
                        <span className="rounded-full bg-media/75 px-2 py-1">{i + 1}</span>
                        {i > 0 && (
                          <button
                            title="前移"
                            className="rounded-full bg-media/80 p-1"
                            onClick={() => reorder(i, i - 1)}
                          >
                            <ChevronLeft size={14} />
                          </button>
                        )}
                        {i < ids.length - 1 && (
                          <button
                            title="后移"
                            className="rounded-full bg-media/80 p-1"
                            onClick={() => reorder(i, i + 1)}
                          >
                            <ChevronRight size={14} />
                          </button>
                        )}
                        <button
                          title="移出"
                          className="rounded-full bg-media/80 p-1"
                          onClick={() => setIds(ids.filter((id) => id !== a.id))}
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  ref={stage}
                  className="relative max-h-full max-w-full touch-none overflow-hidden"
                  style={{
                    aspectRatio: size.w ? `${size.w}/${size.h}` : undefined,
                    width: size.w ? `min(100cqw, ${(100 * size.w) / size.h}cqh)` : undefined,
                  }}
                  onPointerDown={(e) => {
                    if (!size.w || split) return;
                    const p = point(e);
                    if (!crop) {
                      if (outline) setPoints([...points, p]);
                      else setSeed(p);
                      return;
                    }
                    e.currentTarget.setPointerCapture(e.pointerId);
                    drag.current = {
                      start: p,
                      center: [(rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2],
                      scale,
                      resize: (e.target as HTMLElement).hasAttribute("data-resize"),
                    };
                  }}
                  onPointerMove={move}
                  onLostPointerCapture={() => {
                    drag.current = null;
                  }}
                >
                  <img
                    alt="编辑原图"
                    draggable={false}
                    src={toAssetUrl(image.filePath)}
                    className="block size-full"
                    onError={() => setError("无法读取原图")}
                    onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                  />
                  {crop && (
                    <div
                      className="absolute cursor-move border-2 border-media-foreground"
                      style={{
                        left: `${rect[0] * 100}%`,
                        top: `${rect[1] * 100}%`,
                        width: `${(rect[2] - rect[0]) * 100}%`,
                        height: `${(rect[3] - rect[1]) * 100}%`,
                        boxShadow: "0 0 0 200vmax color-mix(in srgb,var(--media) 65%,transparent)",
                      }}
                    >
                      <span
                        data-resize
                        className="absolute right-0 bottom-0 size-4 cursor-se-resize rounded-tl-lg bg-media-foreground"
                      />
                    </div>
                  )}
                  {split &&
                    (["x", "y"] as const).map((a) =>
                      lines[a].map((v, i) => (
                        <div
                          key={a + i}
                          title={`${a === "x" ? "竖" : "横"}切线 ${i + 1}`}
                          className={`absolute flex items-center justify-center ${a === "x" ? "inset-y-0 w-4 -translate-x-1/2 cursor-ew-resize" : "inset-x-0 h-4 -translate-y-1/2 cursor-ns-resize"}`}
                          style={a === "x" ? { left: `${v * 100}%` } : { top: `${v * 100}%` }}
                          onPointerDown={(e) => {
                            e.currentTarget.setPointerCapture(e.pointerId);
                            drag.current = { axis: a, index: i, start: point(e), center, scale };
                          }}
                        >
                          <span
                            className={`bg-media-foreground ring-1 ring-media ${a === "x" ? "h-full w-0.5" : "h-0.5 w-full"}`}
                          />
                        </div>
                      )),
                    )}
                  {!crop && !split && (
                    <svg
                      className="pointer-events-none absolute inset-0 size-full"
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                    >
                      {outline && (
                        <polygon
                          points={points.map(([x, y]) => `${x * 100},${y * 100}`).join(" ")}
                          fill="var(--port-image)"
                          fillOpacity={0.3}
                          stroke="var(--media-foreground)"
                          strokeWidth={0.5}
                        />
                      )}
                      {(outline ? points : [seed]).map(([x, y], i) => (
                        <circle
                          key={i}
                          cx={x * 100}
                          cy={y * 100}
                          r={1}
                          fill="var(--media-foreground)"
                          stroke="var(--media)"
                          strokeWidth={0.4}
                        />
                      ))}
                    </svg>
                  )}
                </div>
              )}
            </div>
            <aside className="flex w-56 flex-col gap-3 overflow-auto">
              {crop && (
                <>
                  <strong>画幅比例</strong>
                  <div className="node-segments">
                    {[0, 16 / 9, 9 / 16, 1].map((r, i) => (
                      <button key={r} aria-pressed={format === r} onClick={() => setFormat(r)}>
                        {["原图", "16:9", "9:16", "1:1"][i]}
                      </button>
                    ))}
                  </div>
                  <p className="text-muted-foreground">拖动选框调整位置，拖右下角缩放。</p>
                  <input
                    type="range"
                    aria-label="裁剪范围"
                    min={0.05}
                    max={1}
                    step={0.005}
                    value={scale}
                    onChange={(e) => setScale(+e.target.value)}
                  />
                  <p className="font-mono tabular-nums">
                    {Math.round(rect[2] * size.w) - Math.round(rect[0] * size.w)} ×{" "}
                    {Math.round(rect[3] * size.h) - Math.round(rect[1] * size.h)} px
                  </p>
                </>
              )}
              {split && (
                <>
                  <strong>拆分画格</strong>
                  <div className="node-segments">
                    {[[0.5], [1 / 3, 2 / 3]].map((arr, i) => (
                      <button
                        key={i}
                        aria-pressed={arr.length === lines.x.length}
                        onClick={() => setLines({ x: arr, y: arr })}
                      >
                        {i ? "九宫格" : "四宫格"}
                      </button>
                    ))}
                  </div>
                  <p className="text-muted-foreground">拖动切线微调，或输入像素位置。再次点选宫格可均分。</p>
                  {(["x", "y"] as const).map((a) =>
                    lines[a].map((v, i) => {
                      const extent = a === "x" ? size.w : size.h;
                      return (
                        <label key={a + i} className="flex items-center gap-2">
                          {a === "x" ? "竖" : "横"}线 {i + 1}
                          <input
                            type="number"
                            className="node-field ml-auto w-24 font-mono"
                            value={Math.round(v * extent)}
                            min={1}
                            max={extent - 1}
                            onChange={(e) => {
                              const next = [...lines[a]];
                              next[i] = clamp(
                                +e.target.value / extent,
                                (next[i - 1] ?? 0) + 1 / extent,
                                (next[i + 1] ?? 1) - 1 / extent,
                              );
                              setLines({ ...lines, [a]: next });
                            }}
                          />
                          px
                        </label>
                      );
                    }),
                  )}
                </>
              )}
              {!pick && !crop && !split && (
                <>
                  <strong>提取主体 · 透明 PNG</strong>
                  <div className="node-segments">
                    <button aria-pressed={!outline} onClick={() => setOutline(false)}>
                      点选底色
                    </button>
                    <button aria-pressed={outline} onClick={() => setOutline(true)}>
                      勾勒主体
                    </button>
                  </div>
                  {outline ? (
                    <>
                      <p>沿主体边缘依次点击，自动闭合选区，保留内部。至少选 3 个点。</p>
                      <button className="version-action" onClick={() => setPoints(points.slice(0, -1))}>
                        撤销上一个点
                      </button>
                      <button className="version-action" onClick={() => setPoints([])}>
                        清空轮廓
                      </button>
                    </>
                  ) : (
                    <>
                      <p>点击要移除的背景，只移除相连的相近颜色。复杂背景请用「勾勒主体」。</p>
                      <label>颜色容差 · {tolerance}</label>
                      <input
                        type="range"
                        aria-label="颜色容差"
                        min={0}
                        max={200}
                        value={tolerance}
                        onChange={(e) => setTolerance(+e.target.value)}
                      />
                    </>
                  )}
                </>
              )}
              {join && (
                <>
                  <div className="node-segments">
                    <button aria-pressed={!vertical} onClick={() => setVertical(false)}>
                      横向拼接
                    </button>
                    <button aria-pressed={vertical} onClick={() => setVertical(true)}>
                      纵向拼接
                    </button>
                  </div>
                  <label className="flex items-center gap-2">
                    边距{" "}
                    <input
                      type="range"
                      className="min-w-0 flex-1"
                      min={0}
                      max={512}
                      value={gap}
                      onChange={(e) => setGap(+e.target.value)}
                    />
                    {gap} px
                  </label>
                  <label className="flex items-center gap-2">
                    底色
                    <input
                      disabled={transparent}
                      type="color"
                      value={color}
                      onChange={(e) => setColor(e.target.value)}
                    />
                    <input type="checkbox" checked={transparent} onChange={(e) => setTransparent(e.target.checked)} />
                    透明
                  </label>
                </>
              )}
              {pick && (
                <>
                  <strong>
                    项目图片 · {ids.length} / {compare ? 2 : 12}
                  </strong>
                  <input
                    className="node-field"
                    placeholder="搜索图片"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <div className="grid grid-cols-3 gap-1">
                    {libraryImages
                      .filter((a) => a.name.toLowerCase().includes(search.toLowerCase()))
                      .map((a) => (
                        <button
                          key={a.id}
                          title={a.name}
                          aria-pressed={ids.includes(a.id)}
                          className="cursor-pointer overflow-hidden rounded-lg border-2 border-transparent aria-pressed:border-foreground"
                          onClick={() =>
                            setIds(
                              ids.includes(a.id)
                                ? ids.filter((id) => id !== a.id)
                                : [...ids.slice(0, compare ? 1 : 11), a.id],
                            )
                          }
                        >
                          <Thumbnail
                            className="aspect-square w-full object-cover"
                            loading="lazy"
                            path={a.thumbPath ?? undefined}
                            alt={a.name}
                          />
                        </button>
                      ))}
                  </div>
                </>
              )}
            </aside>
          </div>
          <footer className="flex items-center justify-between gap-3">
            {error ? (
              <p role="alert" className="break-all text-destructive">
                {error}
              </p>
            ) : (
              <span className="text-muted-foreground">
                {compare ? "选择两张图并排或用滑杆对比" : "本地处理 · 生成新素材并加入画布，保留原图"}
              </span>
            )}
            <button
              className="node-primary"
              disabled={
                busy || (pick ? items.length < 2 : !size.w) || (mode === "背景移除" && outline && points.length < 3)
              }
              onClick={() => void track(submit())}
            >
              {busy
                ? "处理中…"
                : compare
                  ? "开始对比"
                  : split
                    ? `切割为 ${(lines.x.length + 1) ** 2} 张`
                    : "保存新图片"}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
