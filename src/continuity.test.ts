import { describe, expect, it } from "vitest";
import { batchRows, batchTasks, estimate, materialGraph } from "@/lib/batch";
import { cardReferences } from "@/lib/cards";
import { parseCanvasJson, serializeCanvasJson } from "@/lib/canvas-schema";
import { createNode } from "@/lib/node-factory";
import { parsePlan, splitStory, storyGraph } from "@/lib/story-plan";
import type { Asset, ReferenceCard } from "@/lib/library";
import type { Output } from "@/lib/ai";
import { canvasShots, compareShots } from "@/lib/storyboard";
import type { StoryPlan } from "@/types/canvas";

const card: ReferenceCard = {
  id: "c",
  kind: "角色",
  name: "林小雨",
  description: "短发",
  outfit: "蓝衣",
  images: ["front", "side", null],
};
const story = "空街。\n她撑伞。\n她抬头。\n路灯。";
const plan: StoryPlan = {
  story,
  seconds: 16,
  ratio: "9:16",
  rows: splitStory(story, 16).map((r, i) => ({ ...r, cards: [1, 2].includes(i) ? [card.name] : [] })),
};

describe("连续镜头", () => {
  it("100 镜分批制作不重复，按草稿顺序导出并保留换版前的裁剪、静音和排序", () => {
    const rows = splitStory(Array.from({ length: 100 }, (_, i) => `场景 ${i}`).join("\n"), 400);
    const draft = { ...plan, rows };
    const first = storyGraph([], draft, new Set([rows[0].id, rows[58].id]));
    const rest = storyGraph(first.nodes, draft);
    expect(rest.nodes).toHaveLength(98 * 4);
    const { nodes } = parseCanvasJson(
      serializeCanvasJson([...first.nodes, ...rest.nodes], [...first.edges, ...rest.edges], undefined, [], draft),
    );
    expect(storyGraph(nodes, draft).nodes).toHaveLength(0);
    const images = batchRows(nodes, [], "image");
    expect(images).toHaveLength(100);
    expect(images.every((r) => r.nodes.length === 1 && r.nodes[0].type === "image")).toBe(true);
    const videos = nodes.filter((n) => n.type === "video");
    const assets = videos.map((n) => ({ id: n.id, filePath: `${n.id}.mp4`, kind: "video" }) as Asset);
    const outputs = videos.map((n, i) => ({ nodeId: n.id, filePath: assets[i].filePath, active: true }) as Output);
    const shots = canvasShots(nodes, outputs, assets, rows);
    expect(shots[58].nodeId).toBe(videos[1].id);
    const cuts = [{ ...shots[58], assetId: "previous", start: 1, end: 3, muted: true }, shots[0]];
    const { updated, additions, outdated } = compareShots(cuts, shots, new Map());
    expect(updated[0]).toEqual({ ...cuts[0], assetId: videos[1].id });
    expect(updated[1]).toBe(cuts[1]);
    expect(outdated).toEqual(new Set([cuts[0].id]));
    expect(additions).toHaveLength(98);
    expect(cuts[0].assetId).toBe("previous");
  });
  it("预估按实际请求和币种分开计算，含未知价格和本地任务，锁定不受强制重跑影响", () => {
    const pos = { x: 0, y: 0 };
    const image = createNode("image", pos);
    image.data.count = 4;
    const [film, text, local, pinned] = [
      createNode("video", pos),
      createNode("llm", pos),
      createNode("frame", pos),
      createNode("image", pos),
    ];
    const nodes = [image, film, text, local, pinned];
    const batch = batchTasks(
      batchRows(nodes, []),
      nodes.map((n) => n.id),
      new Set(),
      false,
      new Set([pinned.id]),
    );
    const cost = estimate(batch.tasks, {
      [image.id]: { provider: "A", model: "a", price: 0.25, currency: "USD" },
      [film.id]: { provider: "B", model: "b", price: 3, currency: "CNY" },
      [text.id]: { provider: "B", model: "c", price: null, currency: "CNY" },
    });
    expect(cost.requests).toBe(6);
    expect(cost.unknown).toBe(1);
    expect(Object.fromEntries(cost.amounts)).toEqual({ USD: 1, CNY: 3 });
  });
  it("四镜生成不提交，按组试做并跳过已完成的第一镜", () => {
    const { nodes, edges } = storyGraph([], plan);
    const doc = parseCanvasJson(serializeCanvasJson(nodes, edges, undefined, [], plan));
    expect(doc.storyPlan).toEqual(plan);
    expect(nodes).toHaveLength(16);
    expect(edges).toHaveLength(12);
    const rows = batchRows(nodes, []);
    const first = batchTasks(rows, [rows[0].id], new Set(), true);
    expect(first.count).toBe(2);
    const rest = batchTasks(
      rows,
      rows.map((r) => r.id),
      new Set(first.tasks.map((n) => n.id)),
      true,
    );
    expect(rest.count).toBe(6);
    expect(rest.tasks.every((n) => n.data.size === "9:16")).toBe(true);
    for (const [i, row] of rows.entries()) {
      const [pic, film] = row.nodes;
      if (pic.type !== "image" || film.type !== "video") throw new Error();
      expect(edges.some((e) => e.target === film.id && e.source === pic.id && e.targetHandle === "first")).toBe(
        true,
      );
      const ref = cardReferences(pic, nodes, edges, [card]);
      expect(ref.refs.length).toBe(Number(i === 1 || i === 2));
      if (!ref.refs.length) continue;
      expect(ref.refs[0].image).toBe("front");
      expect(cardReferences(film, nodes, edges, [card]).refs[0].index).toBe(-1);
      pic.data.cardUses = { c: { image: 1, outfit: "雨衣" } };
      expect(cardReferences(pic, nodes, edges, [card]).refs[0]).toMatchObject({ image: "side", outfit: "雨衣" });
      expect(card.outfit).toBe("蓝衣");
    }
  });
  it("解析模型围栏，拒绝无效时长；按段拆分保留余秒", () => {
    expect(parsePlan("```json\n" + JSON.stringify(plan.rows) + "\n```")).toHaveLength(4);
    expect(() => parsePlan(JSON.stringify([{ ...plan.rows[0], duration: 61 }]))).toThrow();
    expect(() => parsePlan("错误")).toThrow();
    expect(splitStory(story, 17).map((r) => r.duration)).toEqual([5, 4, 4, 4]);
  });
  it("批量素材按类型连线，提示引用卡片超出单图上限", () => {
    const inputs = (["imageInput", "videoInput", "audioInput", "text"] as const).map((k) =>
      createNode(k, { x: 0, y: 0 }),
    );
    const { edges } = materialGraph([], inputs, "video", "动作");
    expect(edges.map((e) => e.targetHandle)).toEqual(["first", "referenceVideo", "referenceAudio", "in"]);
    const graph = materialGraph([], inputs.slice(0, 1), "image", "@林小雨 站在街上");
    const pic = graph.nodes[2];
    if (pic.type !== "image") throw new Error();
    expect(cardReferences(pic, graph.nodes, graph.edges, [card]).warning).toContain("最多支持 1 张");
    pic.data.cardUses = { c: { image: -1 } };
    expect(cardReferences(pic, graph.nodes, graph.edges, [card]).warning).toBe("");
  });
});
