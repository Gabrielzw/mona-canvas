import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const settingsField = "h-9 w-full min-w-0 rounded-lg border border-border-strong bg-background/70 px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-ring disabled:opacity-50";

export function SettingsSwitch({ checked, onChange, disabled, children }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground has-disabled:cursor-default has-disabled:opacity-60">
      <input type="checkbox" role="switch" className="peer sr-only" checked={checked} disabled={disabled}
        onChange={event => onChange(event.target.checked)} />
      <span aria-hidden="true" className="relative h-4.5 w-8 shrink-0 rounded-full border border-border-strong bg-secondary
        after:absolute after:top-0.5 after:left-0.5 after:size-3 after:rounded-full after:bg-muted-foreground
        motion-safe:transition-colors motion-safe:after:transition-transform peer-checked:bg-primary
        peer-checked:after:translate-x-3.5 peer-checked:after:bg-primary-foreground
        peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring" />
      {children}
    </label>
  );
}

export function SettingsDisclosure({ title, icon, children, className }: {
  title: string;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <details className={cn("group rounded-lg border border-border-strong bg-background/30", className)}>
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-accent [&::-webkit-details-marker]:hidden">
        {icon}
        {title}
        <ChevronDown className="ml-auto size-4 text-muted-foreground group-open:rotate-180 motion-safe:transition-transform" aria-hidden="true" />
      </summary>
      <div className="border-t p-3">{children}</div>
    </details>
  );
}
