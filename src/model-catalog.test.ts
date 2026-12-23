import { expect, test } from "vitest";
import { availableModels, modelConstraints, modelMatches, referenceLimit, syncModels } from "./lib/model-catalog";
import type { ModelInfo, ModelProbe, ProviderSettings } from "./lib/ai";

const model = (kind: ModelInfo["kind"], name: string): ModelInfo => ({ kind, name, ratios: [] });
const site = {
  models: [], chatModels: [], chatUrl: "", image: "", video: "", llm: "",
  rules: {}, favorites: [], referenceLimits: {},
} as unknown as ProviderSettings;
const probe: ModelProbe = {
  balance: null,
  models: ["vid", "pic", "voice", "vid"],
  catalog: {
    vid: { ...model("video", "可灵 1080p"), images: 2, seconds: [4, 45] },
    pic: model("image", "香蕉 3.0"),
    voice: model("audio", "配音"),
  },
};

test("同步后按类型选取默认值，过滤跨类型的收藏、最近、手动规则和音频", () => {
  const saved = syncModels({ ...site, favorites: ["pic"], rules: { vid: { price: 9 } } }, probe, false);
  expect(saved).toMatchObject({ models: ["vid", "pic", "voice"], video: "vid", image: "pic", llm: "" });
  expect(availableModels(saved, "video", ["pic", "voice"])).toEqual(["vid"]);
  expect(availableModels(saved, "image")).toEqual(["pic"]);
  expect(availableModels(saved, "llm")).toEqual([]);
  expect(modelMatches("vid", saved.catalog!.vid, "可灵 1080P")).toBe(true);
  expect(modelConstraints(saved, "video", "vid").seconds).toEqual([4, 45]);
  expect(referenceLimit(saved, "video", "vid")).toBe(2);
});

test("即客优先使用内置默认型号，重新同步保留用户选择", () => {
  const image = "image-2.5-1K", video = "seedance-2.5-flash-480";
  const full = {
    ...probe, models: [...probe.models, image, video],
    catalog: { ...probe.catalog, [image]: model("image", image), [video]: model("video", video) },
  };
  const first = syncModels({ ...site, jik: true }, full, false);
  expect(first).toMatchObject({ image, video });
  expect(syncModels({ ...first, video: "vid" }, full, false).video).toBe("vid");
});

test("刷新保留自定义默认、收藏和手动限制，不会清空失败前的模型", () => {
  const before = { ...site, video: "custom", favorites: ["vid"], rules: { vid: { durations: [5] } }, referenceLimits: { vid: 1 } };
  const next = syncModels(before, probe, false);
  expect(next.video).toBe("custom");
  expect(next.favorites).toEqual(["vid"]);
  expect(referenceLimit(next, "video", "vid")).toBe(1);
  expect(modelConstraints(next, "video", "vid").durations).toEqual([5]);
  expect(modelConstraints(next, "video", "vid").seconds).toBeUndefined();
  expect(() => syncModels(next, { ...probe, models: [] }, false)).toThrow();
  expect(next.models.length).toBe(3);
});

test("独立文本接口与主站刷新相互隔离，大量模型均可检索", () => {
  const chat = syncModels({ ...site, chatUrl: "https://example.test/v1" }, {
    models: ["chat"], catalog: { chat: model("llm", "写作") }, balance: null,
  }, true);
  const ids = Array.from({ length: 76 }, (_, i) => "m-" + i);
  const next = syncModels(chat, {
    models: ids, catalog: Object.fromEntries(ids.map((id, i) => [id, model(i < 20 ? "image" : "video", id)])), balance: null,
  }, false);
  expect(availableModels(next, "llm")).toEqual(["chat"]);
  expect(availableModels(next, "image")).toHaveLength(20);
  expect(availableModels(next, "video")).toHaveLength(56);
  expect(next.llm).toBe("chat");
});
