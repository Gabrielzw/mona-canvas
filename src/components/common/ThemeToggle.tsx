import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Moon, Sun } from "lucide-react";
import type { MouseEvent } from "react";
import { flushSync } from "react-dom";
import { SPRING_PRESS } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings";

interface ThemeToggleProps {
  className?: string;
}

type DocumentWithViewTransition = Document & {
  startViewTransition?: (callback: () => void) => { finished: Promise<void> };
};

/**
 * Animated light/dark theme toggle adapted from @beui/theme-toggle.
 * Uses the View Transition API circular reveal when supported and respects reduced motion.
 */
export function ThemeToggle({ className }: ThemeToggleProps) {
  const resolvedTheme = useSettingsStore((s) => s.resolvedTheme);
  const setTheme = useSettingsStore((s) => s.setTheme);
  const prefersReducedMotion = useReducedMotion();

  const isDark = resolvedTheme === "dark";
  const nextTheme = isDark ? "light" : "dark";
  const label = isDark ? "切换至浅色模式" : "切换至深色模式";

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    const doc = document as DocumentWithViewTransition;
    const canTransition =
      typeof doc.startViewTransition === "function" && !prefersReducedMotion;

    if (!canTransition) {
      void setTheme(nextTheme);
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const x = `${rect.left + rect.width / 2}px`;
    const y = `${rect.top + rect.height / 2}px`;
    const root = document.documentElement;
    root.style.setProperty("--theme-vt-x", x);
    root.style.setProperty("--theme-vt-y", y);
    root.setAttribute("data-theme-vt", "circle");

    const transition = doc.startViewTransition(() => {
      flushSync(() => {
        void setTheme(nextTheme);
      });
    });

    void transition.finished.finally(() => {
      root.removeAttribute("data-theme-vt");
    });
  };

  return (
    <motion.button
      type="button"
      onClick={handleClick}
      whileTap={prefersReducedMotion ? undefined : { scale: 0.92 }}
      transition={SPRING_PRESS}
      title={label}
      aria-label={label}
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-full border border-border-strong bg-card text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <AnimatePresence mode="wait" initial={false}>
        {isDark ? (
          <motion.span
            key="sun"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, rotate: -45, scale: 0.7 }}
            animate={{ opacity: 1, rotate: 0, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, rotate: 45, scale: 0.7 }}
            transition={{ duration: 0.16 }}
            className="inline-flex"
          >
            <Sun className="size-3.5" />
          </motion.span>
        ) : (
          <motion.span
            key="moon"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, rotate: 45, scale: 0.7 }}
            animate={{ opacity: 1, rotate: 0, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, rotate: -45, scale: 0.7 }}
            transition={{ duration: 0.16 }}
            className="inline-flex"
          >
            <Moon className="size-3.5" />
          </motion.span>
        )}
      </AnimatePresence>
    </motion.button>
  );
}
