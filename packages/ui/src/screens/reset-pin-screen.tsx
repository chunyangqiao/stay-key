import { isValidPin } from "@stay-key/core";
import * as React from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { BrandHeader } from "../components/app-header";
import { PinOtp } from "../components/pin-otp";
import { ReadOnlyNotice } from "../components/read-only-notice";
import { Screen, ScreenBody } from "../components/screen";
import { Button } from "../components/ui/button";
import { Label } from "../components/ui/label";
import { getErrorMessage } from "../error-message";
import { useReadOnly } from "../hooks/use-read-only";
import { panelPaths } from "../paths";
import { useStayKeyClient, useStayKeyState } from "../state";

export function ResetPinScreen() {
  const client = useStayKeyClient();
  const unlocked = useStayKeyState((state) => state.unlocked);
  const readOnly = useReadOnly();
  const navigate = useNavigate();

  const [pin, setPin] = React.useState("");
  const [error, setError] = React.useState<string | undefined>();
  const [pending, setPending] = React.useState(false);

  const canSubmit = unlocked && !readOnly && isValidPin(pin) && !pending;

  async function handleSave() {
    if (!unlocked) {
      setError("会话已失效，请重新找回。");
      return;
    }
    if (!isValidPin(pin)) {
      setError("请输入 6 位数字 PIN 码。");
      return;
    }

    setPending(true);
    setError(undefined);
    try {
      if (!(await client.resetPin(pin))) {
        setError("会话已失效，请重新找回。");
        return;
      }
      await client.touchActivity();
      void navigate(panelPaths.home, { replace: true });
      toast.success("PIN 码已更新");
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <Screen>
      <BrandHeader />
      <ScreenBody className="px-4 pt-7 pb-8">
        <h2 className="text-title font-semibold text-foreground">设置新的 PIN 码</h2>
        <p className="mt-2 text-sm leading-5 text-muted-foreground">
          验证通过。请设置新的 6 位数字 PIN 码。
        </p>
        {readOnly ? (
          <ReadOnlyNotice className="mt-2">
            Desktop 离线，只读状态下无法重置 PIN 码。
          </ReadOnlyNotice>
        ) : null}

        <div className="mt-7">
          <Label htmlFor="reset-pin">新 PIN 码</Label>
          <PinOtp
            className="mt-2"
            id="reset-pin"
            value={pin}
            onChange={(next) => {
              setPin(next);
              if (error) {
                setError(undefined);
              }
            }}
            disabled={pending}
            invalid={Boolean(error)}
            aria-label="新 PIN 码"
            autoFocus
            onEnterSubmit={() => {
              if (canSubmit) {
                void handleSave();
              }
            }}
          />
          <p className="mt-2 min-h-5 text-micro text-muted-foreground">
            {error ? <span className="text-destructive">{error}</span> : "请输入 6 位数字"}
          </p>
        </div>

        <Button className="mt-4 w-full" disabled={!canSubmit} onClick={() => void handleSave()}>
          {pending ? "保存中…" : "保存并继续"}
        </Button>
      </ScreenBody>
    </Screen>
  );
}
