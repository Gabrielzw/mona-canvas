import { AiNode } from "@/components/nodes/AiNode";
import { FrameNode } from "./FrameNode";
import { GroupNode } from "@/components/nodes/GroupNode";
import { MediaInputNode } from "@/components/nodes/MediaInputNode";
import { TextNode } from "@/components/nodes/TextNode";

export const nodeTypes = {
  frame: FrameNode,
  llm: AiNode,
  image: AiNode,
  video: AiNode,
  audio: AiNode,
  text: TextNode,
  imageInput: MediaInputNode,
  videoInput: MediaInputNode,
  audioInput: MediaInputNode,
  note: TextNode,
  group: GroupNode,
} as const;
