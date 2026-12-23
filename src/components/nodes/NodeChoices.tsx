import { Bot, BoxSelect, Image, Music2, ScanLine, SquarePlay, StickyNote, Type } from "lucide-react";
import { nodeLabels } from "@/lib/node-factory";
import type { MonaNodeType } from "@/types/canvas";

export const nodeIcons = {
  text: Type, image: Image, video: SquarePlay, audio: Music2, llm: Bot, frame: ScanLine,
  imageInput: Image, videoInput: SquarePlay, audioInput: Music2, note: StickyNote, group: BoxSelect,
};

export const catalog = (["text", "image", "video", "audio", "audioInput", "frame", "llm", "note", "group"] as const).map(type => ({
  type, label: nodeLabels[type], icon: nodeIcons[type],
}));

export function NodeChoices({ choices, onChoose }: {
  choices: typeof catalog;
  onChoose: (type: MonaNodeType) => void;
}) {
  return <div className="space-y-1">
    {choices.map(({ type, label, icon: Icon }) => (
      <button key={type} onClick={() => onChoose(type)} className="node-choice">
        <Icon size={16} />{label}
      </button>
    ))}
  </div>;
}
