import * as React from "react";

import { useNavigate } from "react-router";

import { Button } from "@/components/ui/button";
import { isValidPin } from "@stay-key/core";
import { setPendingPin } from "@/shared/onboarding/onboarding-draft";
import { BrandHeader } from "../components/app-header";
import { panelPaths } from "../paths";
import { PinOtp } from "../components/pin-otp";
import { Screen, ScreenBody } from "../components/screen";

export function SetupPinScreen() {
  const navigate = useNavigate();
  const [pin, setPin] = React.useState("");
  const [error, setError] = React.useState<string | undefined>();

  function handleNext() {
    if (!isValidPin(pin)) {
      setError("请输入 6 位数字 PIN 码。");
      return;
    }
    setError(undefined);
    setPendingPin(pin);
    void navigate(panelPaths.setupRecovery);
  }

  return (
    <Screen>
      <BrandHeader />
      <ScreenBody className="relative flex flex-col px-4 pt-7 pb-8">
        <h2 className="text-title font-semibold text-foreground">设置 PIN 码</h2>
        <p className="mt-2 text-sm leading-5 text-muted-foreground">
          请设置用于解锁本机保险库的 6 位数字 PIN 码。
        </p>

        <PinOtp
          className="mt-9"
          id="setup-pin"
          value={pin}
          onChange={(next) => {
            setPin(next);
            if (error) {
              setError(undefined);
            }
          }}
          invalid={Boolean(error)}
          autoFocus
          onEnterSubmit={handleNext}
        />
        <p className="mt-2 min-h-5 text-micro text-muted-foreground">
          {error ? <span className="text-destructive">{error}</span> : null}
        </p>

        <div className="mt-auto pt-8">
          <Button className="w-full" disabled={!isValidPin(pin)} onClick={handleNext}>
            下一步
          </Button>
        </div>
      </ScreenBody>
    </Screen>
  );
}
