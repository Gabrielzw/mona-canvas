import { bracketToken } from "./video-references";

export const instructions = {
  润色: "润色语言，使描述准确、流畅，保留原意。",
  补细节: "补充主体外观、环境质感、空间与光影细节。",
  增强电影感: "用镜头焦段、景别、布光、景深和色调增强电影感。",
  精简: "精简重复内容，保留主体、动作、风格和必要限制。",
  翻译成英文: "翻译成自然准确的英文提示词。",
  视频提示词: "改写为视频提示词，明确动作时序、运镜和环境动态。",
  三种风格: "分别用纪实摄影、手绘插画、未来电影三种风格改写。只输出含三个字符串的 JSON 数组，每项为完整提示词。",
  参考图反推: "观察图片，以人物（或主体）、构图、光线、画风四个小标题分段写出可复现画面的中文提示词。",
};
export type PromptMode = keyof typeof instructions;
const tokens = new RegExp([
  bracketToken.source,
  /@(?:Image|Video|Audio)\d+|\{\{\s*input\s*\}\}|@[\p{L}\p{N}_-]+/u.source,
].join("|"), "giu");

export function promptRange(prompt: string, start: number, end: number) {
  if (start === end) return { start: 0, end: prompt.length };
  for (const match of prompt.matchAll(tokens)) {
    const right = match.index + match[0].length;
    if (start < right && end > match.index) {
      start = Math.min(start, match.index);
      end = Math.max(end, right);
    }
  }
  return { start, end };
}

export function retainReferences(original: string, edited: string) {
  const available: string[] = edited.match(tokens) ?? [];
  const missing: string[] = [];
  for (const ref of original.match(tokens) ?? []) {
    const i = available.indexOf(ref);
    if (i < 0) missing.push(ref);
    else available.splice(i, 1);
  }
  return [...missing, edited.trim()].join(" ");
}

export function parseSuggestions(mode: PromptMode, text: string, source: string) {
  if (mode !== "三种风格") return [retainReferences(source, text)];
  let options: unknown;
  try {
    options = JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1));
  } catch {
    options = text
      .split(/\n(?=(?:方案\s*)?[123一二三][、.：:])/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (!Array.isArray(options) || options.length !== 3 || options.some((s) => typeof s !== "string" || !s.trim()))
    throw new Error("模型没有返回三个完整方案，请重试");
  return options.map((s) => retainReferences(source, s));
}
