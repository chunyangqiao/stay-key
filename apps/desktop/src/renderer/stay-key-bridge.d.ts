import type { StayKeyBridge } from "@/shared/client-messages";

declare global {
  interface Window {
    stayKey: StayKeyBridge;
  }
}
