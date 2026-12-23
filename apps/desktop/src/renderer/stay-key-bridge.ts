import type { StayKeyBridge } from "@/shared/client-messages";

function isStayKeyBridge(value: unknown): value is StayKeyBridge {
  return (
    typeof value === "object" &&
    value !== null &&
    "request" in value &&
    typeof value.request === "function" &&
    "onState" in value &&
    typeof value.onState === "function"
  );
}

export function readStayKeyBridge(target: Window): StayKeyBridge {
  const candidate: unknown = Reflect.get(target, "stayKey");
  if (!isStayKeyBridge(candidate)) {
    throw new Error("Desktop preload bridge is unavailable.");
  }
  return candidate;
}
