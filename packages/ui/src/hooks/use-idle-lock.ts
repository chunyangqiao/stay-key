import * as React from "react";

import { toast } from "sonner";

import { useStayKeyClient, useStayKeyState } from "../state";

function reportLockFailure(): void {
  toast.message("无法更新解锁会话，请重试。");
}

export function useIdleLock() {
  const client = useStayKeyClient();
  const { unlocked, lockReason } = useStayKeyState();
  const previous = React.useRef({ unlocked, lockReason });

  React.useEffect(() => {
    const was = previous.current;
    if (!unlocked && (was.unlocked || was.lockReason !== lockReason)) {
      if (lockReason === "system") {
        toast.message("系统已锁屏，保险库已锁定");
      } else if (lockReason === "idle") {
        toast.message("已自动锁定");
      }
    }
    previous.current = { unlocked, lockReason };
  }, [unlocked, lockReason]);

  React.useEffect(() => {
    if (!unlocked) {
      return;
    }
    const onActivity = () => {
      void client.touchActivity().catch(reportLockFailure);
    };
    onActivity();
    return client.watchActivity(onActivity);
  }, [client, unlocked]);
}
