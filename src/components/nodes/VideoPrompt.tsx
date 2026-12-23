import { history, historyKeymap, insertNewline, standardKeymap } from "@codemirror/commands";
import { Compartment, EditorState, StateField, Transaction } from "@codemirror/state";
import { Decoration, EditorView, keymap, placeholder, WidgetType } from "@codemirror/view";
import { useLayoutEffect, useRef } from "react";
import { toAssetUrl } from "@/lib/ipc";
import { bracketToken, type VideoReference } from "@/lib/video-references";
import { useCanvasStore } from "@/stores/canvas";
import type { AiNodeData } from "@/types/canvas";

// The assistant and card picker share the same text offsets across all node types.
export function promptSelection(id: string) {
  const el = document.getElementById("prompt-" + id)!;
  if (el instanceof HTMLTextAreaElement) {
    return { start: el.selectionStart, end: el.selectionEnd, focusAt(pos: number) {
      el.focus();
      el.setSelectionRange(pos, pos);
    } };
  }
  const editor = EditorView.findFromDOM(el)!;
  const { from, to } = editor.state.selection.main;
  return { start: from, end: to, focusAt(pos: number) {
    if (!el.isConnected) return;
    editor.focus();
    editor.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
  } };
}

// Keep clipboard, selection offsets, IME composition and undo in the original plain text.
class MediaChip extends WidgetType {
  constructor(readonly token: string, readonly ref: VideoReference) { super(); }

  eq(other: MediaChip) {
    return this.token === other.token && this.ref.name === other.ref.name &&
      this.ref.thumb === other.ref.thumb && this.ref.label === other.ref.label;
  }

  toDOM() {
    const chip = document.createElement("span");
    chip.className = "prompt-chip";
    chip.title = this.token + " · " + this.ref.label + " · " + this.ref.name;
    chip.setAttribute("aria-label", chip.title);
    if (this.ref.thumb) {
      const image = document.createElement("img");
      image.src = toAssetUrl(this.ref.thumb);
      image.alt = "";
      image.draggable = false;
      chip.append(image);
    } else {
      chip.append({ image: "▧", audio: "♫", video: "▶" }[this.ref.kind]);
    }
    const text = document.createElement("span");
    text.textContent = this.ref.name;
    chip.append(text);
    return chip;
  }
}

function chipExtension(refs: VideoReference[], bindings: AiNodeData["promptBindings"]) {
  const sources = new Map(refs.map(ref => [ref.edge.source, ref]));
  const decorate = (state: EditorState) => {
    if (!bindings) return Decoration.none;
    const ranges = [];
    for (const match of state.doc.toString().matchAll(bracketToken)) {
      const key = match[0].slice(1, -1).toLowerCase();
      const source = bindings[key];
      if (!source) continue;
      const ref = sources.get(source);
      const mark = ref && ref.kind === match[1].toLowerCase()
        ? Decoration.replace({ widget: new MediaChip(match[0], ref) })
        : Decoration.mark({ class: "text-warning underline decoration-dotted" });
      ranges.push(mark.range(match.index, match.index + match[0].length));
    }
    return Decoration.set(ranges);
  };
  return StateField.define({
    create: decorate,
    update: (value, tr) => tr.docChanged ? decorate(tr.state) : value,
    provide: field => [
      EditorView.decorations.from(field),
      EditorView.atomicRanges.of(view => view.state.field(field)),
    ],
  });
}

export function VideoPrompt({ id, prompt, bindings, refs, font }: {
  id: string; prompt: string; bindings: AiNodeData["promptBindings"]; refs: VideoReference[]; font: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const chips = useRef(new Compartment());
  useLayoutEffect(() => {
    const state = useCanvasStore.getState;
    const editor = new EditorView({
      parent: host.current!,
      doc: prompt,
      extensions: [
        chips.current.of([]),
        EditorView.contentAttributes.of({ id: "prompt-" + id, "aria-label": "提示词", "aria-multiline": "true" }),
        EditorView.lineWrapping,
        placeholder("描述画面与动作，输入 [image1]、[audio1]、[video1] 后点击「自动匹配」"),
        history(),
        keymap.of([{ key: "Enter", run: insertNewline, shift: insertNewline }, ...standardKeymap, ...historyKeymap]),
        EditorView.domEventHandlers({
          focus: () => state().beginNodeEdit(id),
          blur: () => state().commitNodeEdit(id),
        }),
        EditorView.updateListener.of(update => {
          if (update.docChanged && !update.transactions.some(t => t.annotation(Transaction.remote))) {
            state().updateNodeData(id, { prompt: update.state.doc.toString() });
          }
        }),
      ],
    });
    view.current = editor;
    return () => {
      view.current = null;
      editor.destroy();
      state().commitNodeEdit(id);
    };
  }, [id]);
  useLayoutEffect(() => {
    view.current!.dispatch({ effects: chips.current.reconfigure(chipExtension(refs, bindings)) });
  }, [bindings, refs]);
  useLayoutEffect(() => {
    const editor = view.current!;
    if (editor.state.doc.toString() !== prompt) editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: prompt },
      annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
    });
  }, [prompt]);
  return <div className="video-prompt" ref={host} style={{ fontSize: 13 * font / 100 }} />;
}
