import { describe, expect, it } from "vitest";
import { batchRows, batchTasks, materialGraph } from "@/lib/batch";
import { cardReferences } from "@/lib/cards";
import { parseCanvasJson, serializeCanvasJson } from "@/lib/canvas-schema";
import { createNode } from "@/lib/node-factory";
import { parsePlan, splitStory, storyGraph } from "@/lib/story-plan";
import type { ReferenceCard } from "@/lib/library";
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
      expect(edges.some((e) => e.target === film.id && e.source === pic.id && e.targetHandle === "first")).toBe(true);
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
