import * as React from "react";

import { Screen, ScreenBody } from "../components/screen";
import { Alert, AlertDescription } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { getErrorMessage } from "../error-message";
import { useStayKeyClient, useStayKeyState } from "../state";

import type { PairDesktopResult, SyncStatus } from "../client";

const PAIRING_ERROR_MESSAGE: Record<Extract<PairDesktopResult, { ok: false }>["error"], string> = {
  "invalid-code": "配对码不正确，请检查后重试。",
  "expired-code": "配对码已过期，请在 Desktop 中重新生成。",
  "used-code": "配对码已被使用，请在 Desktop 中重新生成。",
  "invalid-request": "配对请求无效，请重新输入配对码。",
  unavailable: "Desktop 当前无法完成配对，请解锁 Desktop 后重试。",
  "service-unavailable": "无法连接 Desktop，请确认 Desktop 正在运行。",
};

function PairingForm() {
  const client = useStayKeyClient();
  const [code, setCode] = React.useState("");
  const [error, setError] = React.useState<string | undefined>();
  const [pending, setPending] = React.useState(false);

  if (!client.pairDesktop) {
    return <p className="mt-6 text-sm text-muted-foreground">此客户端不支持连接 Desktop。</p>;
  }

  async function connect(event: React.FormEvent) {
    event.preventDefault();
    if (pending || !client.pairDesktop || code.trim() === "") {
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
    <>
      <h2 className="mt-6 text-title font-semibold text-foreground">连接 Desktop</h2>
      <p className="mt-2 text-sm leading-5 text-muted-foreground">
        保险库由 Desktop 保存。请在 Desktop 的设置中生成配对码，再在此输入，以授权这个浏览器。
      </p>

      <form className="mt-6 flex flex-col gap-3" onSubmit={(event) => void connect(event)}>
        <label className="flex flex-col gap-1.5" htmlFor="desktop-pairing-code">
          <span className="text-xs font-medium text-muted-foreground">配对码</span>
          <Input
            id="desktop-pairing-code"
            className="h-11 font-mono text-base tracking-[0.2em] uppercase"
            placeholder="ABCD-2345"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={error !== undefined}
            value={code}
            disabled={pending}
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

        <Button type="submit" className="w-full" disabled={pending || code.trim() === ""}>
          {pending ? "连接中…" : "连接 Desktop"}
        </Button>
      </form>

      <p className="mt-3 text-xs leading-5 text-muted-foreground">
        配对码与 PIN 码无关，不会解锁保险库，且只能使用一次。
      </p>
    </>
  );
}

function ConnectionStatus({ status }: { status: Exclude<SyncStatus, "local-only" | "unpaired"> }) {
  if (status === "connected") {
    return (
      <>
        <h2 className="mt-6 text-title font-semibold text-foreground">已连接 Desktop</h2>
        <p className="mt-2 text-sm leading-5 text-muted-foreground">
          配对成功，此浏览器已获得独立的客户端凭据。请保持 Desktop 运行，以维持连接。
        </p>
      </>
    );
  }

  if (status === "connecting") {
    return (
      <>
        <h2 className="mt-6 text-title font-semibold text-foreground">正在连接 Desktop…</h2>
        <p className="mt-2 text-sm leading-5 text-muted-foreground">
          已保存此浏览器的配对凭据，正在建立与 Desktop 的连接。
        </p>
      </>
    );
  }

  return (
    <>
      <h2 className="mt-6 text-title font-semibold text-foreground">与 Desktop 的连接已断开</h2>
      <p className="mt-2 text-sm leading-5 text-muted-foreground">
        此浏览器仍保有配对凭据，并会在后台自动重连。请确认 Desktop 正在运行。
      </p>
    </>
  );
}

function useStatus() {
  return useStayKeyState((state) => state.sync.status);
}

export function ConnectDesktopScreen() {
  const status = useStatus();
  if (status === "local-only") {
    return null;
  }

  return (
    <Screen>
      <ScreenBody className="flex flex-col justify-center px-4 py-10">
        {status === "unpaired" ? <PairingForm /> : <ConnectionStatus status={status} />}
      </ScreenBody>
    </Screen>
  );
}
