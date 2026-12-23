import { NodeChangeset } from "@xyflow/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseCanvasJson, parseViewportJson, serializeCanvasJson } from "@/lib/canvas-schema";
import { createNode } from "@/lib/node-factory";
import { saveProjectCanvas, saveProjectViewport, importProjectMedia, saveAssetThumbnail } from "@/lib/ipc";
import { attachReference, flushCanvasWithImports, importMediaIntoExistingNode, importMediaIntoNewNodes } from "@/lib/import-media";
import { queuePoster } from "@/lib/video-thumb";
import { connectionFromHandles, dropPort, planConnection, referencePorts, validateConnection, videoMode } from "@/lib/ports";
import { instantiate, portableGraph } from "@/lib/templates";
import { matchesAsset, type Asset } from "@/lib/library";
import { canvasShots, moveShot, shotFrames,shotAt,shotSource } from "@/lib/storyboard";
import type { Output } from "@/lib/ai";
import { useCanvasStore } from "@/stores/canvas";
import { editedNodes } from "@/lib/image-edit";
import { groupMembers } from "@/lib/canvas-geometry";
import { promptRange, parseSuggestions } from "@/lib/prompt";
import { matchPrompt, promptTokens, videoReferences } from "@/lib/video-references";
import { NODE_PORTS } from "@/lib/ports";
import type { ImportedMedia, MonaNode, ProjectDetail } from "@/types/canvas";

vi.mock("@/lib/ipc", () => ({
  saveProjectCanvas: vi.fn(), saveProjectViewport: vi.fn(), importProjectMedia: vi.fn(), saveAssetThumbnail: vi.fn(),
  createProject: vi.fn(), listProjects: vi.fn(), renameProject: vi.fn(), duplicateProject: vi.fn(), deleteProject: vi.fn(),
}));
const state = useCanvasStore.getState;
const pos = { x: 0, y: 0 };
const text = createNode("text", pos);
function load(id = "A", nodes = [text]) {
  state().loadProject({ id, canvasJson: serializeCanvasJson(nodes, []), viewportJson: "{}", schemaVersion: 1 } as ProjectDetail);
}
beforeEach(() => {
  vi.stubGlobal("window", globalThis);
  vi.useFakeTimers();
  vi.mocked(saveProjectCanvas).mockResolvedValue("now");
  load();
});
afterEach(() => {
  state().reset();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("groups bracket tokens, preserves selection boundaries and ignores non-media text", () => {
  const prompt = "【场景】[Image1][audio12][video3]和[image1] [audio0] [image] [video-1] @Image1";
  expect(promptTokens(prompt)).toEqual([
    { key: "image1", kind: "image", index: 1, count: 2 },
    { key: "audio12", kind: "audio", index: 12, count: 1 },
    { key: "video3", kind: "video", index: 3, count: 1 },
  ]);
  const { start, end } = promptRange(prompt, 6, 8);
  expect(prompt.slice(start, end)).toBe("[Image1]");
  expect(parseSuggestions("润色", "[image1]海边", "[image1]和[image1]")).toEqual(["[image1] [image1]海边"]);
});

it("matches by type and source, excluding text, frame ports and disconnected bindings", () => {
  const nodes = (["imageInput", "audioInput", "videoInput", "image", "text", "frame"] as const)
    .map(type => createNode(type, pos));
  const edges = ["reference", "referenceAudio", "referenceVideo", "reference", "in", "first"]
    .map((targetHandle, i) => ({ id: String(i), source: nodes[i].id, target: "v", targetHandle }));
  const refs = videoReferences(edges, nodes, new Map());
  expect(refs.map(r => r.label)).toEqual(["@Image1", "@Audio1", "@Video1", "@Image2"]);
  const matches = matchPrompt("[image2][audio1][video1][image3]", refs);
  expect(matches.map(m => m.suggested?.label)).toEqual(["@Image2", "@Audio1", "@Video1", undefined]);
  expect(matches[0].options).toEqual([refs[0], refs[3]]);
  const bindings = { image1: nodes[3].id, audio1: nodes[0].id };
  const [chosen, wrongType] = matchPrompt("[image1][audio1]", refs, bindings);
  expect(chosen.bound).toBe(refs[3]);
  expect(wrongType.broken).toBe(true);
  expect(matchPrompt("[image1]", refs.slice(0, 3), bindings)[0]).toMatchObject({ broken: true, suggested: undefined });
});

it("keeps matched sources through history, canvas storage, duplication and template round trips", () => {
  const input = createNode("imageInput", pos);
  const node = createNode("video", pos);
  node.data.prompt = "[image1]";
  load("a", [input, node]);
  state().onConnect({ source: input.id, target: node.id, sourceHandle: "out", targetHandle: "reference" });
  state().updateNodeData(node.id, { promptBindings: { image1: input.id } }, { recordHistory: true });
  state().undo();
  expect(state().nodes[1].data.promptBindings).toBeUndefined();
  state().redo();
  const doc = parseCanvasJson(serializeCanvasJson(state().nodes, state().edges));
  expect(doc.nodes[1].data.promptBindings).toEqual({ image1: input.id });
  state().selectAll();
  state().duplicateSelected();
  expect(state().nodes[3].data.promptBindings).toEqual({ image1: state().nodes[2].id });
  const { graph } = portableGraph(doc.nodes, doc.edges, false, false, { name: "模板", description: "", recommended: "" });
  expect(graph.nodes[1].data.promptBindings).toEqual({ image1: 0 });
  expect(JSON.stringify(graph)).not.toContain(input.id);
  const restored = instantiate(graph, {});
  expect(restored.nodes[1].data.promptBindings).toEqual({ image1: restored.nodes[0].id });
});

it("splits a board, connects a tile to a video and copies only its group with remapped links", () => {
  const [group,...tiles] = editedNodes(state().nodes,text.id,[1,2,3,4].map(i=>({...picture,assetId:String(i)})));
  state().addNodes([group,...tiles]);
  expect(tiles[0].position.x).toBe(tiles[2].position.x);
  expect(tiles[0].position.y).toBeLessThan(tiles[2].position.y);
  state().addConnectedNode(tiles[1].id,NODE_PORTS.imageInput[0],"video",{x:1500,y:150});
  expect(state().edges[0].targetHandle).toBe("reference");
  state().selectNode(group.id);
  state().duplicateSelected();
  const copy=state().nodes.find(n=>n.data.title==="镜头 02")!;
  const members=groupMembers(state().nodes,new Set([copy.id]));
  expect(members.size).toBe(5);
  expect(state().edges).toHaveLength(2);
  expect(members.has(state().edges[1].source)&&members.has(state().edges[1].target)).toBe(true);
  expect(members.has(state().edges[0].source)).toBe(false);
  state().undo();
  expect(state().edges).toHaveLength(1);
  state().undo();
  expect(state().edges).toHaveLength(0);
  state().undo();
  expect(state().nodes).toEqual([text]);
});

it("pastes a group on an emptied canvas and saves finite coordinates and remapped members", async () => {
  state().addNodes([createNode("image", { x: 480, y: 24 })]);
  state().selectAll();
  state().groupSelection();
  const positions = state().nodes.map(n => n.position);
  state().selectAll();
  state().copySelected();
  state().deleteSelected();
  expect(state().nodes).toHaveLength(0);
  state().pasteClipboard();
  expect(await state().saveNow()).toBe(true);
  const { nodes } = parseCanvasJson(vi.mocked(saveProjectCanvas).mock.calls[0][0].canvasJson);
  expect(nodes.map(n => n.position)).toEqual(positions);
  expect(nodes[2].data.members).toEqual([nodes[0].id, nodes[1].id]);
  expect(nodes[0].id).not.toBe(text.id);
});

it("rejects non-finite positions on save and repairs already damaged coordinates on load", () => {
  const broken = { ...text, position: { x: -Infinity, y: 42 } };
  expect(() => serializeCanvasJson([broken], [])).toThrow("坐标");
  const repaired = parseCanvasJson(JSON.stringify({ nodes: [broken, createNode("note", pos)], edges: [] }));
  expect(Number.isFinite(repaired.nodes[0].position.x)).toBe(true);
  expect(repaired.nodes[0].position.y).toBe(42);
  expect(repaired.nodes[1].position).toEqual(pos);
});

it("keeps books across layout undo and scopes them to the current project",async()=>{
  state().addNodes([createNode("image",pos),createNode("video",pos)]);
  const marks=[{name:"第二镜",x:-123,y:100,zoom:0.5}];
  state().setBookmarks(marks);
  state().arrange("竖排",true);
  expect(state().nodes[0].position).toEqual(pos);
  expect(state().nodes[2].position.y).toBeGreaterThan(0);
  state().undo();
  expect(state().nodes[2].position).toEqual(pos);
  await state().saveNow();
  expect(parseCanvasJson(vi.mocked(saveProjectCanvas).mock.calls[0][0].canvasJson).bookmarks).toEqual(marks);
  load("B");
  expect(state().bookmarks).toEqual([]);
});

it("retains input markers even across a partial selection and three alternative rewrites",()=>{
  const source="雨夜 @Image1 回头 {{input}}";
  const range=promptRange(source,5,11);
  expect(source.slice(range.start,range.end)).toBe("@Image1 ");
  expect(parseSuggestions("三种风格",'```json\\n["a","b","c"]\\n```',source)).toEqual(["a","b","c"].map(v=>`@Image1 {{input}} ${v}`));
});

it("keeps schema and dimensions but drops transient selection and measurement", () => {
  const raw = serializeCanvasJson([{ ...text, selected: true, measured: { width: 123 }, dragging: true, width: 280 }], []);
  expect(JSON.parse(raw)).toEqual({ schema_version: 1, nodes: [{ ...text, width: 280 }], edges: [] });
  expect(() => parseCanvasJson('{"schema_version":2,"nodes":[],"edges":[]}')).toThrow();
  expect(() => parseCanvasJson("{bad json")).toThrow();
  expect(parseViewportJson('{"x":1,"y":2,"zoom":0}')).toEqual({ ...pos, zoom: 1 });
});

it("uses the current output of a copied project, with selected video nodes taking priority", () => {
  const generated = createNode("video", pos);
  const input = createNode("videoInput", { x: 400, y: 0 });
  input.data.assetId = "import";
  const videos = [{ id: "copy", filePath: "local.mp4" }, { id: "old", filePath: "old.mp4" }] as Asset[];
  const outputs = [
    { id: "other", nodeId: generated.id, active: false, filePath: "old.mp4" },
    { id: "output", nodeId: generated.id, active: true, filePath: "local.mp4" },
  ] as Output[];
  const nodes = [input, text, generated];
  expect(canvasShots(nodes, outputs, videos).map(s => s.assetId)).toEqual(["copy", "import"]);
  const shot = canvasShots(nodes, outputs, videos)[0];
  expect(shotSource(shot,nodes,[])).toBe(generated);
  expect(shotSource({...shot,nodeId:undefined},nodes,[{...outputs[0],assetId:"copy"}])).toBe(generated);
  input.selected = true;
  expect(canvasShots(nodes, outputs, videos).map(s => s.assetId)).toEqual(["import"]);
});

it("locates preview cuts on the 24 fps export timeline including the final frame",()=>{
  const frames=[12,7,24];
  expect(shotAt(frames,11/24)).toBe(0);
  expect(shotAt(frames,12/24)).toBe(1);
  expect(shotAt(frames,19/24)).toBe(2);
  expect(shotAt(frames,43/24)).toBe(2);
});

it("keeps per-shot trims on reorder, across saves and graph undo, and isolated from other projects", async () => {
  const a = { id: "a", assetId: "repeat", start: 0, end: 0.5, muted: true };
  const b = { id: "b", assetId: "repeat", start: 1.5, end: null, muted: false };
  const original = [a, b];
  const board = { shots: moveShot(original, 1, 0), portrait: true, narration: { assetId: "voice" } };
  expect(original).toEqual([a,b]);
  expect(board.shots).toEqual([b,a]);
  state().addNodes([createNode("note", pos)]);
  state().setStoryboard(board);
  state().undo();
  await state().saveNow();
  const saved = vi.mocked(saveProjectCanvas).mock.calls[0][0];
  expect(parseCanvasJson(saved.canvasJson).storyboard).toEqual(board);
  load("B");
  expect(state().storyboard).toBeUndefined();
  state().loadProject(saved as ProjectDetail);
  expect(state().storyboard).toEqual(board);
  expect(shotFrames(b, 2)).toBe(12);
  expect(shotFrames(a, 0.49)).toBe(0);
  expect(shotFrames({ ...a, start: 0.49 }, 2)).toBe(0);
  expect(shotFrames({ ...a, start: -1 }, 2)).toBe(0);
});

it("rejects cycles, wrong types and connections into media sources", () => {
  const nodes = [text, createNode("text", pos), createNode("text", pos), createNode("imageInput", pos)];
  const [a,b,c,image] = nodes.map(n => n.id);
  const edges = [{id:"ab",source:a,target:b},{id:"bc",source:b,target:c}];
  const connect = (from: string, to: string) => validateConnection(nodes,from,"out",to,"in",edges);
  expect(connect(c,a).reason).toContain("循环");
  expect(connect(a,c).valid).toBe(true);
  expect(connect(image,b).reason).toContain("image → text");
  expect(connect(b,image).valid).toBe(false);
});

it("routes quick-add to image inputs and keeps video reference modes exclusive", () => {
  const image = createNode("image", pos);
  const other = createNode("imageInput", pos);
  load("A", [image, other]);
  state().addConnectedNode(image.id, { id: "out", label: "图片", type: "image", direction: "output" }, "video");
  const { nodes, edges } = state();
  const video = nodes[2];
  expect(edges[0].targetHandle).toBe("reference");
  const connect = (port: string) => validateConnection(nodes, other.id, "out", video.id, port, edges);
  expect(connect("first").valid).toBe(false);
  expect(connect("reference").valid).toBe(true);
  expect(validateConnection(nodes, image.id, "out", video.id, "reference", edges).valid).toBe(false);
  expect(connect("in").valid).toBe(false);
  expect(validateConnection(nodes, other.id, "out", video.id, "last", [{ ...edges[0], targetHandle: "first" }]).valid).toBe(true);
  state().undo();
  expect(state().nodes).toHaveLength(2);
});

it("routes shared handles by source type, leaving explicit frame ports and invalid inputs alone", () => {
  const image = createNode("imageInput", pos);
  const video = createNode("video", pos);
  const nodes = [image, video, text];
  expect(dropPort(nodes, image.id, video.id, "in")).toBe("reference");
  expect(dropPort(nodes, image.id, video.id, "last")).toBe("last");
  expect(dropPort(nodes, text.id, video.id, "in")).toBe("in");
  expect(dropPort(nodes, image.id, text.id, "in")).toBe("in");
});

it("previews either drag direction without edits, then switches frame inputs and audio in one undo step", () => {
  const target = createNode("video", pos);
  const first = createNode("imageInput", pos);
  const last = createNode("frame", pos);
  const audio = createNode("audioInput", pos);
  load("A", [target, first, last, audio, text]);
  const input = { nodeId: target.id, type: "target", id: "in" } as const;
  const output = { nodeId: audio.id, type: "source", id: "out" } as const;
  const link = connectionFromHandles(input, output)!;
  expect(connectionFromHandles(output, input)).toEqual(link);
  expect(connectionFromHandles(output, null)).toBeNull();
  const connect = (source: MonaNode, targetHandle: string) => state().onConnect({
    source: source.id, sourceHandle: "out", target: target.id, targetHandle,
  });
  connect(text, "in");
  expect(videoMode(state().edges)).toBe("文生视频");
  connect(first, "first");
  connect(last, "last");
  const before = state();
  const preview = planConnection(before.nodes, before.edges, link);
  expect(preview.valid).toBe(true);
  expect(preview.targetHandle).toBe("referenceAudio");
  expect(videoMode([...preview.edges, preview])).toBe("多参考");
  expect(state()).toBe(before);
  expect(videoMode(before.edges)).toBe("首尾帧");
  state().onConnect(link);
  expect(state().edges.map(e => e.targetHandle)).toEqual(["in", "reference", "reference", "referenceAudio"]);
  expect(state().past.length).toBe(before.past.length + 1);
  const committed = state().edges;
  connect(first, "first");
  expect(state().edges).toBe(committed);
  state().undo();
  expect(state().edges.map(e => e.targetHandle)).toEqual(["in", "first", "last"]);
  state().redo();
  expect(videoMode(state().edges)).toBe("多参考");
  for (const edge of state().edges.slice(1)) state().disconnect(edge.id);
  expect(videoMode(state().edges)).toBe("文生视频");
});

it("keeps a single image when switching to frames and rejects lossy or cyclic switches", () => {
  const [video, source, img, other] = [createNode("video", pos), createNode("video", pos),
    createNode("imageInput", pos), createNode("imageInput", pos)];
  load("A", [video, source, img, other]);
  const connect = (from: MonaNode, to: MonaNode, targetHandle = "in") =>
    state().onConnect({ source: from.id, sourceHandle: "out", target: to.id, targetHandle });
  connect(img, video);
  connect(other, video, "last");
  expect(state().edges.map(e => e.targetHandle)).toEqual(["first", "last"]);
  connect(video, source);
  const edges = state().edges;
  connect(source, video);
  expect(state().edges).toBe(edges);
  expect(state().toast).toContain("循环");
  state().addConnectedNode(video.id, referencePorts[1], "audioInput");
  expect(state().edges.map(e => e.targetHandle)).toEqual(["reference", "reference", "referenceVideo", "referenceAudio"]);
  state().undo();
  expect(state().edges.map(e => e.targetHandle)).toEqual(["first", "last", "referenceVideo"]);
});

it("serializes writes, draining changes made while a close/save barrier waits", async () => {
  let release!: (value: string) => void;
  vi.mocked(saveProjectCanvas).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  state().updateNodeData(text.id, { text: "old" });
  const first = state().saveNow();
  await Promise.resolve();
  state().updateNodeData(text.id, { text: "latest" });
  const second = state().saveNow();
  await Promise.resolve();
  expect(saveProjectCanvas).toHaveBeenCalledTimes(1);
  release("old");
  expect(await Promise.all([first, second])).toEqual([true,true]);
  expect(saveProjectCanvas).toHaveBeenCalledTimes(2);
  expect(vi.mocked(saveProjectCanvas).mock.calls[1][0].canvasJson).toContain("latest");
  expect(state().saveStatus).toBe("saved");
});

const picture: ImportedMedia = {
  kind: "image", name: "image.png", filePath: "image.png", assetId: "asset",
  thumbPath: "thumb.png", width: 720, height: 480, sizeBytes: 120,
};

it("allows one video per frame, and frame results can feed image ports", () => {
  const video = createNode("videoInput", pos);
  const frame = createNode("frame", pos);
  const next = createNode("video", pos);
  const nodes = [video, frame, next, text];
  expect(validateConnection(nodes, video.id, "out", frame.id, "in").valid).toBe(true);
  expect(validateConnection(nodes, text.id, "out", frame.id, "in").valid).toBe(false);
  expect(validateConnection(nodes, next.id, "out", frame.id, "in", [
    { id: "v", source: video.id, target: frame.id, targetHandle: "in" },
  ]).valid).toBe(false);
  expect(validateConnection(nodes, frame.id, "out", next.id, "first").valid).toBe(true);
});

it("exports group contents without runtime data and remaps only internal edges on each insert", () => {
  const group = { ...createNode("group", pos), selected: true, width: 900 };
  const image = createNode("imageInput", pos);
  Object.assign(image.data, { filePath: "secret.jpg", assetId: "old", apiKey: "private", progress: 25 });
  const gen = createNode("video", { x: 400, y: 0 });
  const outside = createNode("text", { x: 1000, y: 0 });
  const nodes = [group, image, gen, outside];
  const edges = [{ id: "a", source: image.id, target: gen.id, targetHandle: "first" },
    { id: "b", source: outside.id, target: gen.id, targetHandle: "in" }];
  const info = { name: "续写", description: "模板说明", recommended: "5s" };
  const { graph, refs } = portableGraph(nodes, edges, true, true, info);
  expect(refs).toEqual({ 1: "old" });
  expect(JSON.stringify(graph)).not.toMatch(/secret|private|progress|old|assetId/);
  expect(graph.nodes).toHaveLength(3);
  expect(graph.edges).toHaveLength(1);
  const a = instantiate(graph, { 1: picture });
  const b = instantiate(graph, {}, a.nodes);
  expect(b.nodes[1].data.assetId).toBeUndefined();
  expect(a.nodes[1].data.assetId).toBe(picture.assetId);
  expect(a.edges[0]).toMatchObject({ source: a.nodes[1].id, target: a.nodes[2].id, targetHandle: "first" });
  expect(b.edges[0].source).not.toEqual(a.edges[0].source);
  state().insertWorkflow(a);
  state().undo();
  expect(state().nodes).toEqual([text]);
  expect(state().edges).toHaveLength(0);
  state().redo();
  expect(state().edges).toEqual(a.edges);
  graph.edges[0].port = "in";
  expect(() => instantiate(graph, {})).toThrow("不兼容");
});

it("round-trips the selected provider and text-only card overrides without credentials", () => {
  const image = createNode("image", pos);
  const providerId = crypto.randomUUID();
  const card = crypto.randomUUID();
  Object.assign(image.data, {
    prompt: "@小雨 走进雨中", providerId, model: "custom", apiKey: "forbidden",
    cardUses: { [card]: { image: -1, outfit: "黄雨衣", apiKey: "hidden" } },
  });
  const { graph } = portableGraph([image], [], false, false, { name: "雨夜", description: "", recommended: "" });
  const raw = JSON.stringify(graph);
  expect(raw).not.toMatch(/apiKey|forbidden|hidden/);
  expect(instantiate(JSON.parse(raw), {}).nodes[0].data).toMatchObject({
    providerId, model: "custom", cardUses: { [card]: { image: -1, outfit: "黄雨衣" } },
  });
});

it("combines exact tags with node name and partial text", () => {
  const asset = { name: "风景.png", tags: ["场景", "Dark"], meta: {} } as Asset;
  expect(matchesAsset(asset, "#dark 镜头 风景", "镜头02")).toBe(true);
  expect(matchesAsset(asset, "#场", "镜头02")).toBe(false);
});

it("keeps outgoing edges when uploading into an empty generator and restores the job on undo", async () => {
  const image = createNode("image", pos);
  const video = createNode("video", pos);
  load("A", [image, video]);
  state().onConnect({ source: image.id, sourceHandle: "out", target: video.id, targetHandle: "first" });
  vi.mocked(importProjectMedia).mockResolvedValueOnce(picture);
  await importMediaIntoExistingNode("A", image.id, "image", "image.png");
  expect(state().nodes[0]).toMatchObject({ type: "imageInput", id: image.id, data: { assetId: "asset" } });
  expect(state().edges[0].source).toBe(image.id);
  state().undo();
  expect(state().nodes[0]).toEqual(image);
  expect(state().edges).toHaveLength(1);
});

it("attaches a reference in one undo step and keeps a single image for image generation", async () => {
  const image = createNode("image", pos);
  load("A", [image]);
  state().selectNode(image.id);
  const port = { id: "reference", label: "参考图", type: "image", direction: "input" } as const;
  vi.mocked(importProjectMedia).mockResolvedValue(picture);
  await attachReference("A", image.id, port, ["image.png"]);
  await attachReference("A", image.id, port, ["another.png"]);
  expect(state().nodes).toHaveLength(2);
  expect(state().nodes[0].selected).toBe(true);
  expect(state().edges[0]).toMatchObject({ target: image.id, targetHandle: "reference", source: state().nodes[1].id });
  state().disconnect(state().edges[0].id);
  expect(state().edges).toHaveLength(0);
  state().undo();
  expect(state().edges).toHaveLength(1);
  state().undo();
  expect(state().nodes).toEqual([image]);
  expect(state().edges).toHaveLength(0);
});

it("routes mixed video references, preserves their order through templates and rejects mismatched ports", async () => {
  const target = createNode("video", pos);
  load("A", [target]);
  vi.mocked(importProjectMedia).mockImplementationOnce(async () => picture)
    .mockResolvedValueOnce({ ...picture, assetId: "second" })
    .mockResolvedValueOnce({ ...picture, kind: "audio", assetId: "music", filePath: "song.wav", thumbPath: null })
    .mockResolvedValueOnce({ ...picture, kind: "video", assetId: "movie", filePath: "clip.mp4" });
  const [image, audio, video] = referencePorts;
  await attachReference("A", target.id, image, ["a.png", "b.png"]);
  await attachReference("A", target.id, audio, ["song.wav"]);
  await attachReference("A", target.id, undefined, ["clip.mp4"]);
  expect(importProjectMedia).toHaveBeenCalledWith("A", "song.wav", "audio");
  const { nodes, edges } = state();
  expect(nodes.map(n => n.type)).toEqual(["video","imageInput","imageInput","audioInput","videoInput"]);
  expect(new Set(nodes.slice(1).map(n => n.position.y)).size).toBe(4);
  expect(edges.map(e => e.data?.portType)).toEqual(["image", "image", "audio", "video"]);
  for (const edge of edges) expect(dropPort(nodes, edge.source, target.id, "in")).toBe(edge.targetHandle);
  expect(validateConnection(nodes, nodes[3].id, "out", target.id, video.id).valid).toBe(false);
  expect(validateConnection(nodes, nodes[1].id, "out", target.id, "first", edges.slice(2)).valid).toBe(false);
  const { graph } = portableGraph(nodes, edges, false, false, {name:"混合", description:"", recommended:""});
  expect(JSON.stringify(graph)).not.toMatch(/song\.wav|clip\.mp4|assetId/);
  expect(instantiate(graph, {}).edges.map(e => e.targetHandle)).toEqual(["reference","reference","referenceAudio","referenceVideo"]);
  state().disconnect(edges[2].id);
  expect(state().edges.map(e => e.data?.portType)).toEqual(["image", "image", "video"]);
  state().undo();
  expect(state().edges).toHaveLength(4);
});

it("updates aspect and geometry together without mutating prior snapshots", () => {
  const video = createNode("video", pos);
  load("A", [video]);
  state().updateNodeData(video.id, { size: "9:16" }, { recordHistory: true });
  expect(Number(state().nodes[0].style?.width)).toBeLessThan(Number(video.style?.width));
  state().undo();
  expect(state().nodes[0]).toEqual(video);
});

it("blocks navigation on failure and retries before leaving", async () => {
  vi.mocked(saveProjectCanvas).mockRejectedValueOnce(new Error("disk full"));
  state().updateNodeData(text.id, { text: "draft" });
  expect(await flushCanvasWithImports()).toBe(false);
  expect(state().saveStatus).toBe("error");
  expect(await flushCanvasWithImports()).toBe(true);
  expect(state().saveStatus).toBe("saved");
});

it("flushes edits and pending media on close before the autosave timer fires", async () => {
  let finishImport!: (media: ImportedMedia) => void;
  vi.mocked(importProjectMedia).mockReturnValueOnce(new Promise(resolve => { finishImport = resolve; }));
  const importing = importMediaIntoNewNodes("A", ["sample.png"], pos);
  state().updateNodeData(text.id, { text: "last keystroke" });
  await vi.advanceTimersByTimeAsync(100);
  const closing = flushCanvasWithImports();
  await Promise.resolve();
  expect(saveProjectCanvas).not.toHaveBeenCalled();
  finishImport({
    kind: "image", name: "sample.png", filePath: "sample.png", assetId: "new",
    thumbPath: null, width: 32, height: 32, sizeBytes: 256,
  });
  await importing;
  expect(await closing).toBe(true);
  const saved = parseCanvasJson(vi.mocked(saveProjectCanvas).mock.calls[0][0].canvasJson);
  expect(saved.nodes[0].data.text).toBe("last keystroke");
  expect(saved.nodes[1].data.assetId).toBe("new");
  await vi.advanceTimersByTimeAsync(1000);
  expect(saveProjectCanvas).toHaveBeenCalledOnce();
});

it("does not rewrite the canvas when just browsing", async () => {
  state().setViewport({ x: 30, y: 40, zoom: 1.5 }, true);
  await vi.advanceTimersByTimeAsync(810);
  expect(saveProjectViewport).toHaveBeenCalledOnce();
  expect(saveProjectCanvas).not.toHaveBeenCalled();
});

it("preserves Ctrl+C through Ctrl+D and isolates the clipboard on project changes", () => {
  state().selectAll();
  state().copySelected();
  state().addNodes([createNode("note", pos)]);
  state().duplicateSelected();
  state().pasteClipboard();
  expect(state().nodes.map(n => n.type)).toEqual(["text", "note", "note", "text"]);
  load("B");
  state().pasteClipboard();
  expect(state().nodes).toHaveLength(1);
});

it("commits one step per group drag or resize, including top-left changes", () => {
  const group = createNode("group", pos);
  load("A", [group, text]);
  state().onNodeDragStart(group.id);
  for (const x of [10, 20]) state().onNodesChange(new NodeChangeset<MonaNode>([
    { type: "position", id: group.id, position: { x, y: 0 }, dragging: true },
  ]));
  expect(state().past).toHaveLength(0);
  state().onNodeDragStop();
  expect(state().nodes[1].position.x).toBe(20);
  state().onNodeResizeStart(group.id);
  state().onNodesChange(new NodeChangeset<MonaNode>([
    { type: "position", id: group.id, position: pos },
    { type: "dimensions", id: group.id, dimensions: {width:540,height:320}, resizing:true, setAttributes:true },
  ]));
  state().onNodeResizeEnd(group.id);
  expect(state().past).toHaveLength(2);
  state().undo();
  expect(state().nodes[0].position.x).toBe(20);
  state().undo();
  expect(state().nodes[1].position.x).toBe(0);
});

it("undoes a committed draft before an intervening insertion and redoes both in order", () => {
  state().beginNodeEdit(text.id);
  state().updateNodeData(text.id, { text: "草稿" });
  const other = createNode("image", pos);
  state().addNodes([other]);
  state().updateNodeData(text.id, { text: "定稿" });
  state().commitNodeEdit(text.id);
  expect(state().past).toHaveLength(2);
  state().undo();
  expect(state().nodes.map(n => n.id)).toEqual([text.id, other.id]);
  expect(state().nodes[0].data.text).toBe(text.data.text);
  state().undo();
  expect(state().nodes).toEqual([text]);
  state().redo();
  expect(state().nodes[1].id).toBe(other.id);
  expect(state().nodes[0].data.text).toBe(text.data.text);
  state().redo();
  expect(state().nodes[0].data.text).toBe("定稿");
});

it("keeps independent property commits on the same node separate from an open draft", () => {
  state().beginNodeEdit(text.id);
  state().updateNodeData(text.id, { text: "内容" });
  state().updateNodeData(text.id, { title: "标题" }, { recordHistory: true });
  state().commitNodeEdit(text.id);
  state().undo();
  expect(state().nodes[0].data).toEqual({ ...text.data, title: "标题" });
  state().undo();
  expect(state().nodes).toEqual([text]);
});

it("shares unchanged objects across 60 edits on a 500-node canvas, preserving every undo step", () => {
  const nodes = Array.from({length:500}, (_,i)=>createNode("text",{x:i*300,y:0}));
  load("large",nodes);
  for(let i=0;i<60;i++) state().updateNodeData(nodes[0].id,{text:`draft ${i}`},{recordHistory:true});
  expect(new Set(state().past.flatMap(s=>s.nodes)).size).toBe(559);
  for(let i=59;i>0;i--){
    state().undo();
    expect(state().nodes[0].data.text).toBe(`draft ${i-1}`);
  }
  state().undo();
  expect(state().nodes).toEqual(nodes);
  state().redo();
  expect(state().nodes[0].data.text).toBe("draft 0");
});

it("persists keyboard movement without pushing stale blur history after undo", () => {
  state().onNodesChange(new NodeChangeset<MonaNode>([{type:"position",id:text.id,position:{x:1,y:0},dragging:false}]));
  expect(state().saveStatus).toBe("dirty");
  state().beginNodeEdit(text.id);
  state().undo();
  state().commitNodeEdit(text.id);
  expect(state().nodes[0].position.x).toBe(0);
  expect(state().past).toHaveLength(0);
});

it("ignores late imports after another project has opened", async () => {
  vi.mocked(importProjectMedia).mockResolvedValue({ kind: "image", name: "a.png" } as ImportedMedia);
  const importing = importMediaIntoNewNodes("A", ["a.png"], pos);
  load("B");
  await importing;
  expect(state().nodes).toHaveLength(1);
});

it("captures a short clip without a seek and writes one binary poster for shared nodes", async () => {
  const video = {
    duration: 0.1, readyState: 2, videoWidth: 160, videoHeight: 90,
    pause: vi.fn(), removeAttribute: vi.fn(), load: vi.fn(),
    onloadedmetadata: () => {}, onloadeddata: () => {},
  };
  const bytes = new Uint8Array([255, 216, 255, 217]);
  const canvas = {
    getContext: () => ({ drawImage: vi.fn() }),
    toBlob: (callback: (blob: Blob) => void) => callback(new Blob([bytes])),
  };
  vi.stubGlobal("document", { createElement: (tag: string) => tag === "video" ? video : canvas });
  vi.mocked(saveAssetThumbnail).mockResolvedValue("poster.jpg");
  const first = queuePoster("A", "clip", "clip.mp4", () => false);
  const copy = queuePoster("A", "clip", "clip.mp4", () => true);
  await Promise.resolve();
  video.onloadedmetadata();
  video.onloadeddata();
  const poster = { durationSec: 0.1, width: 160, height: 90, thumbPath: "poster.jpg" };
  expect(await Promise.all([first, copy])).toEqual([poster, poster]);
  expect(saveAssetThumbnail).toHaveBeenCalledOnce();
  expect(saveAssetThumbnail).toHaveBeenCalledWith("A", "clip", bytes);
  expect(video.removeAttribute).toHaveBeenCalledWith("src");
});
