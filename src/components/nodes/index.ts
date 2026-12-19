import { AiNode } from "@/components/nodes/AiNode";
import { GroupNode } from "@/components/nodes/GroupNode";
import { MediaInputNode } from "@/components/nodes/MediaInputNode";
import { TextNode } from "@/components/nodes/TextNode";

export const nodeTypes = {
  llm: AiNode,
  image: AiNode,
  video: AiNode,
  text: TextNode,
  imageInput: MediaInputNode,
  videoInput: MediaInputNode,
  note: TextNode,
  group: GroupNode,
} as const;
