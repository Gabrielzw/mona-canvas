import { useSyncExternalStore } from "react";

let activeVideoId: string | null = null;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function requestVideoPlayback(id: string): void {
  if (activeVideoId === id) return;
  activeVideoId = id;
  notify();
}

export function stopVideoPlayback(id: string | null = activeVideoId): void {
  if (id === null) return;
  if (activeVideoId !== id) return;
  activeVideoId = null;
  notify();
}

export function subscribeVideoPlayback(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useVideoPlayback(id: string): boolean {
  return useSyncExternalStore(
    subscribeVideoPlayback,
    () => activeVideoId === id,
    () => false,
  );
}
