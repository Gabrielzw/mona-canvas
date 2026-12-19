/**
 * Shared motion constants for Mona Canvas (aligned with beUI / PROJECT_PLAN.md §3.5).
 * Always wrap the root application in <MotionConfig reducedMotion="user">.
 */

export const EASE_OUT = [0.16, 1, 0.3, 1] as const;
export const EASE_IN_OUT = [0.77, 0, 0.175, 1] as const;

export const EASE_OUT_CSS = "cubic-bezier(0.16, 1, 0.3, 1)";
export const MEDIA_DOUBLE_CLICK_MS = 420;

export const GENERATION_FLOW = {
  edge: "1.1s",
  drift: "11s",
  tide: "8s",
  sweep: "6s",
} as const;

/** Fast, tactile button press feedback (~100–160ms). */
export const SPRING_PRESS = {
  type: "spring",
  stiffness: 520,
  damping: 32,
  mass: 0.55,
} as const;

/** Shared-layout glides for tabs, pills, and indicators. */
export const SPRING_LAYOUT = {
  type: "spring",
  stiffness: 360,
  damping: 32,
  mass: 0.6,
} as const;

/** Subtle overlay / panel enter & exit transitions. */
export const TRANSITION_PANEL = {
  duration: 0.24,
  ease: EASE_OUT,
} as const;
