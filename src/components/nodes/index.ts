import { AiNode } from "@/components/nodes/AiNode";
import { GroupNode } from "@/components/nodes/GroupNode";
import { ImageInputNode } from "@/components/nodes/ImageInputNode";
import { NoteNode } from "@/components/nodes/NoteNode";
import { TextNode } from "@/components/nodes/TextNode";
import { VideoInputNode } from "@/components/nodes/VideoInputNode";

export const nodeTypes = {
  llm: AiNode,
  image: AiNode,
  video: AiNode,
  text: TextNode,
  imageInput: ImageInputNode,
  videoInput: VideoInputNode,
  note: NoteNode,
  group: GroupNode,
} as const;
