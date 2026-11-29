import * as React from "react";

import { useNavigate } from "react-router";

import { Button } from "@/components/ui/button";
import { isValidPin } from "@stay-key/core";
import { sessionStamp, useSessionStore } from "@/shared/session/session-store";
import { unlockWithPin } from "@/shared/vault/vault";
import { PinOtp } from "../components/pin-otp";
import { panelPaths } from "../paths";
import { Screen, ScreenBody } from "../components/screen";

export function UnlockScreen() {
  const navigate = useNavigate();
  const setUnlockedSession = useSessionStore((state) => state.setUnlockedSession);
  const vault = useSessionStore((state) => state.vault);

  const [pin, setPin] = React.useState("");
  const [error, setError] = React.useState<string | undefined>();
  const [cooldownUntil, setCooldownUntil] = React.useState<number | undefined>(
    vault?.masterCooldownUntil,
  );
  const [pending, setPending] = React.useState(false);
  const pendingRef = React.useRef(false);

  const coolingDown = cooldownUntil !== undefined && cooldownUntil > Date.now();
  const otpDisabled = coolingDown || pending;

  const handleUnlock = React.useCallback(
    async (enteredPin: string) => {
      if (!isValidPin(enteredPin) || pendingRef.current) {
        return;
      }
      if (cooldownUntil !== undefined && cooldownUntil > Date.now()) {
        return;
      }

      const stamp = sessionStamp();
      pendingRef.current = true;
      setPending(true);
      setError(undefined);
      try {
        const result = await unlockWithPin(enteredPin);
        if (result.ok) {
          setPin("");
          if (!(await setUnlockedSession(result, stamp))) {
            setError("会话已失效，请重新解锁。");
          }
          return;
        }

        if (result.reason === "cooldown") {
          setPin("");
          setCooldownUntil(result.cooldownUntil);
          setError(undefined);
          return;
        }

        if (result.reason === "wrong-secret") {
          setPin("");
          setError("PIN 码错误，请重试");
          if (result.vault) {
            setCooldownUntil(result.vault.masterCooldownUntil);
          }
          return;
        }

        setPin("");
        setError("未找到保险库，请重新设置。");
      } catch {
        setError("无法解锁保险库，请重试。");
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [cooldownUntil, setUnlockedSession],
  );

  return (
    <Screen>
      <ScreenBody className="flex flex-col items-center justify-center px-4 pt-10 pb-14">
        <img src="/icon128.png" alt="" width={64} height={64} className="size-16" />
        <h2 className="mt-4 text-center text-title font-semibold text-foreground">保险库已锁定</h2>
        <p className="mt-2 text-center text-sm text-muted-foreground">请输入 6 位数字 PIN 码</p>

        <PinOtp
          className="mt-8 w-full max-w-[20rem]"
          id="unlock-pin"
          value={pin}
          onChange={(next) => {
            setPin(next);
            if (error) {
              setError(undefined);
            }
          }}
          disabled={otpDisabled}
          invalid={Boolean(error) || coolingDown}
          autoFocus
          onComplete={(enteredPin) => {
            void handleUnlock(enteredPin);
          }}
        />

        {coolingDown ? (
          <div className="mt-3 w-full max-w-[20rem] text-center">
            <p className="text-micro text-destructive">尝试过多，请 30 分钟后重试</p>
            <p className="mt-1.5 text-micro text-muted-foreground">冷却结束后可再次输入</p>
          </div>
        ) : (
          <div className="mt-3 w-full max-w-[20rem] text-center">
            {error ? <p className="text-micro text-destructive">{error}</p> : null}
            <p className={`text-micro text-muted-foreground ${error ? "mt-1.5" : ""}`}>
              {pending ? "解锁中…" : "输入满 6 位后自动解锁"}
            </p>
          </div>
        )}

        <Button
          variant="link"
          className="mt-8"
          disabled={coolingDown}
          onClick={() => void navigate(panelPaths.recover)}
        >
          忘记 PIN 码？
        </Button>
      </ScreenBody>
    </Screen>
  );
}
