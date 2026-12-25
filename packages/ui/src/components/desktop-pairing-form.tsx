import * as React from "react";

import { getErrorMessage } from "../error-message";
import { useStayKeyClient } from "../state";
import { Alert, AlertDescription } from "./ui/alert";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

import type { PairDesktopResult } from "../client";

const PAIRING_ERROR_MESSAGE: Record<Extract<PairDesktopResult, { ok: false }>["error"], string> = {
  "invalid-code": "配对码不正确，请检查后重试。",
  "expired-code": "配对码已过期，请在 Desktop 中重新生成。",
  "used-code": "配对码已被使用，请在 Desktop 中重新生成。",
  "invalid-request": "配对请求无效，请重新输入配对码。",
  unavailable: "Desktop 当前无法完成配对，请解锁 Desktop 后重试。",
  "service-unavailable": "无法连接 Desktop，请确认 Desktop 正在运行。",
};

export function DesktopPairingForm({ disabled = false }: { disabled?: boolean }) {
  const client = useStayKeyClient();
  const [code, setCode] = React.useState("");
  const [error, setError] = React.useState<string | undefined>();
  const [pending, setPending] = React.useState(false);

  if (!client.pairDesktop) {
    return <p className="mt-6 text-sm text-muted-foreground">此客户端不支持连接 Desktop。</p>;
  }

  async function connect(event: React.FormEvent) {
    event.preventDefault();
    if (disabled || pending || !client.pairDesktop || code.trim() === "") {
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      const result = await client.pairDesktop(code);
      if (!result.ok) {
        setError(PAIRING_ERROR_MESSAGE[result.error]);
      }
    } catch (cause) {
      setError(getErrorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="mt-6 flex flex-col gap-3" onSubmit={(event) => void connect(event)}>
      <label className="flex flex-col gap-1.5" htmlFor="desktop-pairing-code">
        <span className="text-sm font-medium text-muted-foreground">配对码</span>
        <Input
          id="desktop-pairing-code"
          className="tracking-[0.2em] uppercase"
          placeholder="ABCD-2345"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          aria-invalid={error !== undefined}
          value={code}
          disabled={disabled || pending}
          onChange={(event) => {
            setCode(event.target.value);
            if (error !== undefined) {
              setError(undefined);
            }
          }}
        />
      </label>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription className="text-destructive">{error}</AlertDescription>
        </Alert>
      ) : null}

      <Button type="submit" className="w-full" disabled={disabled || pending || code.trim() === ""}>
        {pending ? "连接中…" : "连接 Desktop"}
      </Button>
    </form>
  );
}
