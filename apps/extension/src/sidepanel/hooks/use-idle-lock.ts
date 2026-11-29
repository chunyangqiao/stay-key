import * as React from "react";

import { toast } from "sonner";

import {
  watchChromeSessionRemoval,
  watchChromeSystemLock,
} from "@/shared/session/session-persistence";
import {
  checkIdleLock,
  forgetUnlockedSession,
  useSessionStore,
} from "@/shared/session/session-store";

const activityEvents = ["pointerdown", "keydown", "scroll", "input"] as const;

function reportLockFailure(): void {
  toast.message("无法更新解锁会话，请重试。");
}

function reportIdleLock(locked: boolean): void {
  if (locked) {
    toast.message("已自动锁定");
  }
}

export function useIdleLock() {
  const unlocked = useSessionStore((state) => state.unlocked);

  React.useEffect(() => {
    const stopWatchingSystemLock = watchChromeSystemLock(() => {
      const { unlocked: wasUnlocked, lock } = useSessionStore.getState();
      void lock().catch(reportLockFailure);
      if (wasUnlocked) {
        toast.message("系统已锁屏，保险库已锁定");
      }
    });
    const stopWatchingRemoval = watchChromeSessionRemoval((unlockedAt) => {
      reportIdleLock(forgetUnlockedSession(unlockedAt));
    });
    return () => {
      stopWatchingSystemLock();
      stopWatchingRemoval();
    };
  }, []);

  React.useEffect(() => {
    if (!unlocked) {
      return;
    }
    const onActivity = () => {
      void useSessionStore.getState().touchActivity().then(reportIdleLock, reportLockFailure);
    };
    onActivity();
    for (const eventName of activityEvents) {
      window.addEventListener(eventName, onActivity, { passive: true });
    }

    const intervalId = window.setInterval(() => {
      void checkIdleLock().then(reportIdleLock, reportLockFailure);
    }, 5_000);

    return () => {
      for (const eventName of activityEvents) {
        window.removeEventListener(eventName, onActivity);
      }
      window.clearInterval(intervalId);
    };
  }, [unlocked]);
}
