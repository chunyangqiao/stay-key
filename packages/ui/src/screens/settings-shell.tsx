import { ChevronRight } from "lucide-react";
import * as React from "react";

import { cn } from "../utils";

export function SettingsOptionList<T extends string | number>({
  options,
  value,
  onChange,
  name,
  className,
  disabled,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
  name: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <div
      className={cn("overflow-hidden rounded-xl border border-border bg-background", className)}
      role="radiogroup"
      aria-label={name}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              "flex h-10 w-full items-center gap-3 px-3 text-left transition-colors",
              index > 0 && "border-t border-border",
              selected ? "bg-secondary/70" : "hover:bg-accent hover:text-accent-foreground",
              "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
              disabled && "cursor-not-allowed opacity-50",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "grid size-4 shrink-0 place-items-center rounded-full border transition-colors",
                selected ? "border-primary" : "border-input",
              )}
            >
              {selected ? <span className="size-2 rounded-full bg-primary" /> : null}
            </span>
            <span
              className={cn(
                "text-sm",
                selected ? "font-medium text-foreground" : "text-foreground/90",
              )}
            >
              {option.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function SettingsGroup({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("overflow-hidden rounded-xl border border-border bg-background", className)}>
      {children}
    </div>
  );
}

export function SettingsNavRow({
  label,
  value,
  onClick,
}: {
  label: string;
  value?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-11 w-full items-center justify-between gap-3 border-t border-border px-3 text-left transition-colors first:border-t-0 hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <span className="text-sm font-medium text-foreground">{label}</span>
      <span className="flex min-w-0 items-center gap-1 text-meta text-muted-foreground">
        {value ? <span className="truncate">{value}</span> : null}
        <ChevronRight className="size-4 shrink-0" aria-hidden />
      </span>
    </button>
  );
}

export function SettingsActionRow({
  label,
  onClick,
  disabled,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex h-11 w-full items-center px-3 text-left text-sm font-medium text-foreground transition-colors border-t border-border first:border-t-0 hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
    >
      {label}
    </button>
  );
}

export function SettingsStaticRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex h-11 w-full items-center justify-between gap-3 border-t border-border px-3 first:border-t-0">
      <span className="text-sm font-medium text-foreground">{label}</span>
      <span className="text-meta text-muted-foreground">{value}</span>
    </div>
  );
}
