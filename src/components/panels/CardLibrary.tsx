import { Thumbnail } from "@/components/common/Thumbnail";
import { Pencil, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { views } from "@/lib/cards";
import { library, type Asset, type ReferenceCard } from "@/lib/library";

const blank: ReferenceCard = {
  id: "",
  name: "",
  kind: "角色",
  description: "",
  outfit: "",
  images: [null, null, null],
};

export function CardLibrary({ items, query, only }: { items: Asset[]; query: string; only: boolean }) {
  const [cards, setCards] = useState<ReferenceCard[]>([]);
  const [draft, setDraft] = useState<ReferenceCard>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void library
      .cards()
      .then((rows) => {
        if (active) setCards(rows ?? []);
      })
      .catch((e) => setError(String(e)));
    return () => {
      active = false;
    };
  }, []);
  const images = items.filter((a) => a.kind === "image");
  const thumb = (id?: string | null) => {
    const a = images.find((a) => a.id === id);
    return a?.thumbPath ? (
      <Thumbnail
        className="size-12 shrink-0 rounded-lg bg-muted object-contain"
        alt={a.name}
        path={a.thumbPath}
      />
    ) : null;
  };
  const shown = cards.filter((c) =>
    [c.kind, c.name, c.description, c.outfit]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().replace(/^@/, "").toLowerCase()),
  );
  async function save(card: ReferenceCard) {
    setBusy(true);
    setError("");
    try {
      await library.saveCard(card);
      setCards(await library.cards());
      setDraft(undefined);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-3 rounded-2xl border bg-card p-4">
      <div className="flex items-center gap-3">
        <h2 className="font-display text-sm font-semibold">角色与设定卡</h2>
        <span className="flex-1 text-muted-foreground">在提示词中输入 @名称 加空格，跨项目引用。</span>
        <button className="node-primary" disabled={!!draft} onClick={() => setDraft(blank)}>
          <Plus size={14} />
          新建卡片
        </button>
      </div>
      {draft && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save(draft);
          }}
        >
          <fieldset disabled={busy} className="space-y-3 rounded-lg bg-muted/40 p-3">
            <div className="flex items-center gap-2">
              <select
                aria-label="卡片类型"
                className="node-field"
                value={draft.kind}
                onChange={(e) => setDraft({ ...draft, kind: e.target.value as ReferenceCard["kind"] })}
              >
                {["角色", "场景", "道具", "画风"].map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
              <input
                required
                autoFocus
                disabled={!!draft.id}
                maxLength={40}
                className="node-field flex-1"
                placeholder="引用名，如 林小雨（保存后固定）"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
              <button className="node-primary">保存卡片</button>
              <button
                type="button"
                title="放弃编辑"
                className="version-action"
                onClick={() => {
                  setDraft(undefined);
                  setError("");
                }}
              >
                <X size={15} />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-3">
              {views(draft.kind).map((label, i) => (
                <label key={i} className="flex min-w-0 items-center gap-2">
                  {thumb(draft.images[i])}
                  <span className="min-w-0 flex-1">
                    {label}
                    <select
                      className="node-field mt-1 w-full"
                      value={draft.images[i] ?? ""}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          images: draft.images.map((v, j) => (i === j ? e.target.value || null : v)),
                        })
                      }
                    >
                      <option value="">{images.length ? "不使用图片" : "请先导入全局图片"}</option>
                      {images.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </span>
                </label>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <textarea
                className="node-field"
                placeholder={draft.kind === "角色" ? "外貌特征" : "视觉特征"}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
              <textarea
                className="node-field"
                placeholder={draft.kind === "角色" ? "服装设定" : "补充设定"}
                value={draft.outfit}
                onChange={(e) => setDraft({ ...draft, outfit: e.target.value })}
              />
            </div>
          </fieldset>
        </form>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {only && !shown.length && !draft && <p className="text-muted-foreground">暂无匹配的卡片</p>}
      <div className="grid grid-cols-3 gap-2 lg:grid-cols-4">
        {shown.map((c) => (
          <button
            key={c.id}
            disabled={!!draft}
            className="flex min-w-0 items-center gap-2 rounded-lg border p-2 text-left hover:bg-muted"
            onClick={() => setDraft(c)}
          >
            {thumb(c.images.find(Boolean))}
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">
                {c.kind} · @{c.name}
              </span>
              <span className="mt-1 block truncate text-muted-foreground">
                {c.description || c.outfit || "图片设定"}
              </span>
            </span>
            <Pencil size={13} />
          </button>
        ))}
      </div>
    </section>
  );
}
