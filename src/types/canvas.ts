import type { Edge, Node, Viewport } from "@xyflow/react";

export type PortType = "text" | "image" | "video" | "audio" | "any";

export type AiKind = "llm" | "image" | "video" | "audio";
export type MediaKind = "image" | "video" | "audio";
export type MonaNodeType = AiKind | "frame" | "text" | `${MediaKind}Input` | "note" | "group";

export interface FrameData extends Record<string, unknown> {
  title: string;
  mode: "first" | "last" | "at";
  seconds: string;
}

export interface AiNodeData extends Record<string, unknown> {
  providerId?: string;
  /** Lowercase bracket token (without brackets) -> connected source node ID. */
  promptBindings?: Record<string, string>;
  cardUses?: Record<string, { image?: number; outfit?: string }>;
  count?: number;
  title: string;
  prompt: string;
  model: string;
  size: string;
  temperature: string;
  duration: string;
}

export interface PortDef {
  id: string;
  label: string;
  type: PortType;
  direction: "input" | "output";
}

export interface TextNodeData extends Record<string, unknown> {
  title: string;
  text: string;
}

export interface ImageInputNodeData extends Record<string, unknown> {
  title: string;
  assetId?: string;
  fileName?: string;
  filePath?: string;
  thumbPath?: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
}

export interface VideoInputNodeData extends Record<string, unknown> {
  title: string;
  assetId?: string;
  fileName?: string;
  filePath?: string;
  thumbPath?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  sizeBytes?: number;
}

export interface NoteNodeData extends Record<string, unknown> {
  title: string;
  text: string;
}

export interface GroupNodeData extends Record<string, unknown> {
  title: string;
  storyRowId?: string;
  members?: string[];
  collapsed?: boolean;
  color?: string;
}

export type MonaNodeData =
  | FrameData
  | AiNodeData
  | TextNodeData
  | ImageInputNodeData
  | VideoInputNodeData
  | NoteNodeData
  | GroupNodeData;

export type MonaNode =
  | Node<FrameData, "frame">
  | Node<AiNodeData, AiKind>
  | Node<TextNodeData, "text">
  | Node<ImageInputNodeData, "imageInput">
  | Node<VideoInputNodeData, "videoInput">
  | Node<VideoInputNodeData, "audioInput">
  | Node<NoteNodeData, "note">
  | Node<GroupNodeData, "group">;

export interface MonaEdgeData extends Record<string, unknown> {
  portType?: PortType;
}

export type MonaEdge = Edge<MonaEdgeData>;

export interface Shot {
  id: string;
  nodeId?: string;
  assetId: string;
  start: number;
  end: number | null;
  muted: boolean;
}

export interface Storyboard {
  shots: Shot[];
  portrait: boolean;
  narration: { assetId: string } | null;
}

export interface CanvasDocument {
  cover?: {assetId:string;thumbPath:string};
  schema_version: number;
  nodes: MonaNode[];
  edges: MonaEdge[];
  storyboard?: Storyboard;
  bookmarks?: Bookmark[];
  storyPlan?: StoryPlan;
}

export interface StoryRow {
  id: string;
  scale: string;
  scene: string;
  motion: string;
  duration: number;
  cards: string[];
}

export interface StoryPlan {
  story: string;
  seconds: number;
  ratio: string;
  rows: StoryRow[];
}

export interface Bookmark extends Viewport { name: string }

export type CanvasViewport = Viewport;

export interface ProjectSummary {
  id: string;
  name: string;
  coverPath: string | null;
  nodeCount: number;
  edgeCount: number;
  schemaVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectDetail {
  id: string;
  name: string;
  coverPath: string | null;
  canvasJson: string;
  viewportJson: string;
  schemaVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface ImportedMedia {
  assetId: string;
  kind: MediaKind;
  name: string;
  filePath: string;
  thumbPath: string | null;
  width: number | null;
  height: number | null;
  durationSec?: number | null;
  sizeBytes: number;
}
