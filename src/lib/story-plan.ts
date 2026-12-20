import type { MonaEdge, MonaNode, StoryPlan, StoryRow } from "@/types/canvas";
import { bounds, wrapGroup } from "./canvas-geometry";
import { aspectRatio, createNode, mediaWidth } from "./node-factory";
import { validateConnection } from "./ports";

export function newRow(scene = "", duration = 4): StoryRow {
  return { id: crypto.randomUUID(), scale: "中景", scene, motion: "固定镜头", duration, cards: [] };
}

export function splitStory(story: string, seconds: number) {
  let parts = story
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 1)
    parts = story
      .split(/(?<=[。！？!?])/)
      .map((s) => s.trim())
      .filter(Boolean);
  if (!parts.length || parts.length > 100) throw new Error("请输入 1–100 个段落");
  if (seconds < parts.length || seconds > parts.length * 60)
    throw new Error("每镜需 1–60 秒，请调整目标时长或段落数");
  return parts.map((s, i) => newRow(s, Math.floor(seconds / parts.length) + Number(i < seconds % parts.length)));
}

export function parsePlan(raw: string): StoryRow[] {
  let rows: unknown;
  try {
    rows = JSON.parse(raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1));
  } catch {
    rows = null;
  }
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 100 ||
    rows.some(
      (row) =>
        !row ||
        ![row.scale, row.scene, row.motion].every((x) => typeof x === "string" && x.trim()) ||
        !Number.isInteger(row.duration) ||
        row.duration < 1 ||
        row.duration > 60,
    )
  ) {
    throw new Error("模型未返回有效分镜表。请重试，或用按段拆分后手动编辑。");
  }
  return rows.map(({ scale, scene, motion, duration }) => ({
    ...newRow(scene.trim(), duration),
    scale: scale.trim(),
    motion: motion.trim(),
  }));
}

export function storyRequest(plan: StoryPlan) {
  return `将下方故事拆成连贯的电影分镜。画幅 ${plan.ratio}，总时长严格为 ${plan.seconds} 秒，每镜 1–60 整秒，最多 100 镜，尽量每镜 4 秒。保留人物名和 @引用名，维持服装和场景连续性。只返回 JSON 数组，格式：[{"scale":"远景","scene":"具体画面、光线与动作","motion":"缓慢推进","duration":4}]。\n故事：\n${plan.story}`;
}

export function link(nodes: MonaNode[], edges: MonaEdge[], from: MonaNode, to: MonaNode, port: string) {
  const check = validateConnection(nodes, from.id, "out", to.id, port, edges);
  if (!check.valid) throw new Error(check.reason);
  edges.push({
    id: `e_${from.id}_${to.id}_${port}`,
    source: from.id,
    sourceHandle: "out",
    target: to.id,
    targetHandle: port,
    type: "typed",
    data: { portType: check.portType },
  });
}

export function storyGroups(nodes: MonaNode[]) {
  const groups = new Map<string, MonaNode>();
  for (const n of nodes)
    if (n.type === "group" && n.data.storyRowId && n.data.members?.length) groups.set(n.data.storyRowId, n);
  return groups;
}

export function storyGraph(existing: MonaNode[], plan: StoryPlan, selected?: Set<string>) {
  const nodes: MonaNode[] = [],
    edges: MonaEdge[] = [];
  const x = Math.max(0, ...existing.map(bounds).map((b) => b.x + b.width)) + 160;
  const ratio = aspectRatio(plan.ratio) ?? 1;
  const width = mediaWidth(ratio);
  const h = Math.ceil((width - 2) / ratio) + 2;
  const groups = storyGroups(existing);
  const titleNumber = (n: MonaNode) => Number(/^镜头 (\d+)$/.exec(n.data.title)?.[1] ?? 0);
  const titles = new Set(existing.map((n) => n.data.title));
  const linked = plan.rows.findIndex((r) => groups.has(r.id));
  let number = Math.max(0, ...existing.map(titleNumber));
  const offset = linked < 0 ? number : Math.max(0, titleNumber(groups.get(plan.rows[linked].id)!) - linked - 1);
  const name = (n: number) => `镜头 ${String(n).padStart(2, "0")}`;
  for (const [i, row] of plan.rows.entries()) {
    if (groups.has(row.id) || (selected && !selected.has(row.id))) continue;
    let title = name(offset + i + 1);
    while (titles.has(title)) title = name(++number);
    titles.add(title);
    const y = 110 + (nodes.length / 4) * (Math.max(h, 202) + 210);
    const group = createNode("group", { x, y });
    const text = createNode("text", { x, y });
    const image = createNode("image", { x: x + 420, y });
    const video = createNode("video", { x: x + 540 + width, y });
    const mentions = new Set([...row.scene.matchAll(/@([\p{L}\p{N}_-]+)/gu)].map((m) => m[1]));
    const prefix = row.cards
      .filter((name) => !mentions.has(name))
      .map((name) => `@${name} `)
      .join("");
    group.data.title = title;
    group.data.storyRowId = row.id;
    groups.set(row.id, group);
    text.data = { title: `${title} · 提示词`, text: `${prefix}${row.scale}，${row.scene.trim()}` };
    for (const n of [image, video]) {
      n.style = { width };
      Object.assign(n.data, { size: plan.ratio, title: `${title} · ${n === image ? "画面" : "视频"}` });
    }
    Object.assign(video.data, { duration: String(row.duration), prompt: `{{input}}\n运镜：${row.motion}` });
    const children = [text, image, video];
    nodes.push(
      wrapGroup(
        group,
        children.map((n) => (n === text ? n : { ...n, measured: { height: h } })),
      ),
      ...children,
    );
    link(children, edges, text, image, "in");
    link(children, edges, text, video, "in");
    link(children, edges, image, video, "first");
  }
  return { nodes, edges };
}
