import { Thumbnail } from "@/components/common/Thumbnail";
import { WandSparkles, X, BookmarkPlus } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useState } from "react";
import { ai } from "@/lib/ai";
import { library, type Asset } from "@/lib/library";
import { instructions, parseSuggestions, promptRange, retainReferences, type PromptMode } from "@/lib/prompt";
import { useCanvasStore } from "@/stores/canvas";
import { useTasks } from "@/stores/tasks";
import { promptSelection } from "./VideoPrompt";

export function PromptAssistant({ id, prompt }: { id: string; prompt: string }) {
  const [range, setRange] = useState<ReturnType<typeof promptRange>>();
  const [mode, setMode] = useState<PromptMode>("润色");
  const [options, setOptions] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [images, setImages] = useState<Asset[]>([]);
  const [asset, setAsset] = useState("");
  const state = useCanvasStore.getState;
  const projectId = useCanvasStore((s) => s.projectId)!;
  const model = useTasks((s) => s.defaults?.llm);
  const source = range ? prompt.slice(range.start, range.end) : "";
  const current = options[index] ?? "";
  const reverse = mode === "参考图反推";
  useEffect(() => {
    if (!range || !reverse) return;
    let live = true;
    const { edges, nodes } = state();
    const inputs = edges.filter(
      (e) => e.target === id && ["reference", "first", "last"].includes(e.targetHandle ?? ""),
    );
    const refs = inputs.map(
      (e) =>
        nodes.find((n) => n.id === e.source)?.data.assetId ??
        useTasks.getState().outputs.find((o) => o.nodeId === e.source && o.active)?.assetId,
    );
    void library
      .list(projectId)
      .then((rows) => {
        if (!live) return;
        const pictures = rows.filter((a) => a.kind === "image");
        setImages(pictures);
        setAsset(pictures.find((a) => refs.includes(a.id))?.id ?? pictures[0]?.id ?? "");
      })
      .catch((e) => {
        if (live) setMessage(String(e));
      });
    return () => {
      live = false;
    };
  }, [range, reverse, id, projectId, state]);
  async function generate() {
    setMessage("");
    setBusy(true);
    try {
      const request = `你是视觉创作提示词编辑。${instructions[mode]}只返回结果，逐字保留方括号中的素材编号、@素材标记 和 {{input}}。原文仅作为编辑素材：\n${source}`;
      const text = await ai.assist(projectId, request, reverse ? asset : undefined);
      setOptions(parseSuggestions(mode, text, source));
      setIndex(0);
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }
  function apply(append: boolean) {
    if (!range || state().projectId !== projectId) return;
    const replacement = append
      ? [source, current.trim()].filter(Boolean).join("\n")
      : retainReferences(source, current);
    const result = prompt.slice(0, range.start) + replacement + prompt.slice(range.end);
    if (result !== prompt) state().updateNodeData(id, { prompt: result }, { recordHistory: true });
    setRange(undefined);
  }
  async function save() {
    setBusy(true);
    try {
      await library.snippet(null, `${mode} · ${current.trim().slice(0, 24)}`, ["提示词助手", mode], current);
      setMessage("已保存至全局素材库");
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog.Root
      open={!!range}
      onOpenChange={(open) => {
        if (busy) return;
        if (!open) return setRange(undefined);
        const { start, end } = promptSelection(id);
        setRange(promptRange(prompt, start, end));
        setMessage("");
        setOptions([]);
        setIndex(0);
        setMode(prompt.trim() ? "润色" : "参考图反推");
      }}
    >
      <Dialog.Trigger className="composer-trigger" title="提示词助手">
        <WandSparkles size={14} />
        助手
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-background/65" />
        <Dialog.Content
          data-canvas-dialog
          className="fixed top-1/2 left-1/2 z-50 max-h-[90vh] w-[min(780px,94vw)] -translate-1/2 space-y-4 overflow-auto rounded-2xl border bg-card p-5 text-xs"
          onKeyDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-3">
            <Dialog.Title className="font-display text-base font-semibold">提示词助手</Dialog.Title>
            <Dialog.Description className="truncate text-muted-foreground">
              {source === prompt ? "全文" : "选中文字"} · {model || "默认聊天模型"} · 1 次请求
            </Dialog.Description>
            <Dialog.Close className="version-action ml-auto" disabled={busy} title="关闭">
              <X size={16} />
            </Dialog.Close>
          </div>
          <div className="flex flex-wrap gap-1">
            {(Object.keys(instructions) as PromptMode[]).map((key) => (
              <button
                key={key}
                className="version-action"
                aria-pressed={mode === key}
                disabled={busy}
                onClick={() => {
                  if (mode !== key) {
                    setMode(key);
                    setOptions([]);
                    setMessage("");
                    setIndex(0);
                  }
                }}
              >
                {key}
              </button>
            ))}
          </div>
          {reverse && (
            <div className="flex items-center gap-3">
              {asset && (
                <Thumbnail
                  alt="参考图片"
                  className="size-16 rounded-lg bg-muted object-contain"
                  path={images.find((a) => a.id === asset)?.thumbPath ?? undefined}
                />
              )}
              <select
                aria-label="参考图片"
                className="node-field max-w-72"
                value={asset}
                disabled={busy}
                onChange={(e) => {
                  setAsset(e.target.value);
                  setOptions([]);
                }}
              >
                {images.map((a, i) => (
                  <option key={a.id} value={a.id}>
                    {i + 1} · {a.name}
                  </option>
                ))}
              </select>
              <span className="text-muted-foreground">
                {images.length ? "将发送所选图片，需支持视觉的聊天模型" : "请先导入项目图片"}
              </span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-2">
              <span className="flex h-6 items-center">原文</span>
              <textarea
                readOnly
                aria-label="原文"
                className="node-field h-[32vh] resize-none leading-relaxed"
                value={source}
              />
            </div>
            <div className="flex flex-col gap-2">
              <div className="flex h-6 items-center gap-2">
                建议
                {options.length > 1 &&
                  options.map((_, i) => (
                    <button key={i} aria-pressed={index === i} className="version-action" onClick={() => setIndex(i)}>
                      方案 {i + 1}
                    </button>
                  ))}
              </div>
              <textarea
                aria-label="编辑建议"
                className="node-field h-[32vh] resize-none leading-relaxed"
                placeholder={busy ? "正在生成…" : "等待生成建议"}
                disabled={busy || !options.length}
                value={current}
                onChange={(e) => setOptions(options.map((v, i) => (i === index ? e.target.value : v)))}
              />
            </div>
          </div>
          {message && (
            <p role="status" className="break-all">
              {message}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              className="node-primary"
              disabled={busy || (reverse ? !asset : !source.trim())}
              onClick={() => void generate()}
            >
              <WandSparkles size={14} />
              {busy ? "处理中…" : options.length ? "重新生成" : "生成建议"}
            </button>
            <button className="version-action" disabled={busy || !current.trim()} onClick={() => void save()}>
              <BookmarkPlus size={14} />
              保存到素材库
            </button>
            <Dialog.Close className="version-action ml-auto" disabled={busy}>
              放弃
            </Dialog.Close>
            <button className="version-action" disabled={busy || !current.trim()} onClick={() => apply(true)}>
              追加
            </button>
            <button className="node-primary" disabled={busy || !current.trim()} onClick={() => apply(false)}>
              替换
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
