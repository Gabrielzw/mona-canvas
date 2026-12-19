import { Thumbnail } from "@/components/common/Thumbnail";
import { Popover } from "radix-ui";
import { views, type cardReferences } from "@/lib/cards";
import { useCanvasStore } from "@/stores/canvas";
import { useTasks } from "@/stores/tasks";
import { Picker, type Generator } from "./Parameters";

export function CardMentions({ id, data, refs, warning }: Generator & ReturnType<typeof cardReferences>) {
  const cards = useTasks((s) => s.cards);
  const images = useTasks((s) => s.globalImages);
  const state = useCanvasStore.getState;
  const thumb = (asset?: string | null) => {
    const img = images.find((a) => a.id === asset);
    return (
      img?.thumbPath && (
        <Thumbnail
          className="size-10 shrink-0 rounded-lg bg-muted object-contain"
          path={img.thumbPath}
          alt={img.name}
        />
      )
    );
  };
  return (
    <>
      {!!cards.length && (
        <div className="mb-2 flex flex-wrap items-center gap-1 text-xs">
          <Picker title="引用设定卡" label="@ 设定卡">
            {cards.map((c) => (
              <Popover.Close
                className="node-choice"
                key={c.id}
                onClick={() => {
                  const el = document.getElementById(`prompt-${id}`) as HTMLTextAreaElement;
                  const before = data.prompt.slice(0, el.selectionStart).replace(/@$/, "");
                  const start = `${before}@${c.name} `;
                  state().updateNodeData(
                    id,
                    { prompt: start + data.prompt.slice(el.selectionEnd) },
                    { recordHistory: true },
                  );
                  requestAnimationFrame(() => {
                    el.focus();
                    el.setSelectionRange(start.length, start.length);
                  });
                }}
              >
                {thumb(c.images.find(Boolean))}
                {c.kind} · @{c.name}
              </Popover.Close>
            ))}
          </Picker>
          {refs.map(({ card, index, image, outfit }) => {
            const patch = (change: { image?: number; outfit?: string }, recordHistory = true) =>
              state().updateNodeData(
                id,
                { cardUses: { ...data.cardUses, [card.id]: { ...data.cardUses?.[card.id], ...change } } },
                { recordHistory },
              );
            return (
              <div key={card.id} className="flex w-full items-center gap-2 rounded-lg border p-2">
                {thumb(image)}
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 break-all" title={card.description}>
                    @{card.name} · {card.description}
                  </p>
                  <input
                    className="mt-1 w-full border-b bg-transparent py-1 text-muted-foreground outline-none focus:border-ring"
                    placeholder={card.kind === "角色" ? "本节点服装设定" : "本节点补充设定"}
                    value={outfit}
                    onFocus={() => state().beginNodeEdit(id)}
                    onBlur={() => state().commitNodeEdit(id)}
                    onChange={(e) => patch({ outfit: e.target.value }, false)}
                  />
                </div>
                <select
                  aria-label={`选择 ${card.name} 参考图`}
                  className="node-field"
                  value={index}
                  onChange={(e) => patch({ image: Number(e.target.value) })}
                >
                  <option value={-1}>仅文字</option>
                  {views(card.kind).map(
                    (v, i) =>
                      card.images[i] && (
                        <option key={i} value={i}>
                          {v}
                        </option>
                      ),
                  )}
                </select>
              </div>
            );
          })}
          {!!refs.length && <span className="text-muted-foreground">修改仅用于此节点。画面一致性取决于模型。</span>}
        </div>
      )}
      {warning && <p className="mb-2 text-xs text-warning">{warning}</p>}
    </>
  );
}
