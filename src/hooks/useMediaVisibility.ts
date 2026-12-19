import { createContext, useEffect, useRef, useState } from "react";

export const SingleSelection = createContext(false);

// Share one observer for all media; panning does not publish viewport changes
// to every node. The WebView can also become hidden without a layout change.
const consumers = new Map<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;

function refreshVisibility() {
  for (const [element, change] of consumers) {
    if (document.hidden) {
      change(false);
    } else {
      observer?.unobserve(element);
      observer?.observe(element);
    }
  }
}

export function useMediaVisibility<T extends Element = HTMLDivElement>() {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (!observer) {
      observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          consumers.get(entry.target)?.(entry.isIntersecting && !document.hidden);
        }
      });
      document.addEventListener("visibilitychange", refreshVisibility);
    }
    consumers.set(element, setVisible);
    observer.observe(element);
    return () => {
      consumers.delete(element);
      observer?.unobserve(element);
      if (!consumers.size) {
        observer?.disconnect();
        observer = undefined;
        document.removeEventListener("visibilitychange", refreshVisibility);
      }
    };
  }, []);
  return { ref, visible };
}
