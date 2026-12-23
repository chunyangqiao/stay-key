import { cn } from "cn";
import * as React from "react";

export function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex min-h-20 w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-2 text-base text-foreground transition-[border-color,background-color] duration-[var(--dur-micro)] placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-[-1px] focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:focus-visible:outline-destructive min-[48rem]:text-sm dark:bg-input/30",
        className,
      )}
      {...props}
    />
  );
}
