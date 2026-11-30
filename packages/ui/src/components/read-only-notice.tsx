import * as React from "react";

import { cn } from "../utils";

export function ReadOnlyNotice({
  children,
  className,
}: {
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <p className={cn("text-micro text-muted-foreground", className ?? "mb-3")}>
      {children ?? "Desktop 离线，只读状态下无法修改。"}
    </p>
  );
}
