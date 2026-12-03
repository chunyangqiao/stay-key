import * as React from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { AppHeader } from "../components/app-header";
import { Screen, ScreenBody } from "../components/screen";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { getErrorMessage } from "../error-message";
import { panelPaths } from "../paths";
import { useStayKeyClient, useStayKeyState } from "../state";

export function SettingsResetScreen() {
  const navigate = useNavigate();
  const client = useStayKeyClient();
  const { unlocked, sessionId } = useStayKeyState();
  const headingId = React.useId();
  const [acceptedRisk, setAcceptedRisk] = React.useState(false);
  const [error, setError] = React.useState<string | undefined>();
  const [pending, setPending] = React.useState(false);

  async function handleReset(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!unlocked || sessionId === undefined || client.resetVault === undefined) {
      setError("会话已失效，请重新解锁后再试。");
      return;
    }

    setPending(true);
    setError(undefined);
    try {
      if (!(await client.resetVault(sessionId))) {
        setError("会话已失效，请重新解锁后再试。");
        return;
      }
      toast.success("保险库已重置");
      void navigate(panelPaths.welcome);
    } catch (caught) {
      setError(getErrorMessage(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <Screen>
      <AppHeader title="重置保险库" onBack={() => void navigate(panelPaths.settings)} />
      <ScreenBody className="px-4 py-5">
        <form aria-labelledby={headingId} onSubmit={(event) => void handleReset(event)}>
          <h2 id={headingId} className="sr-only">
            重置保险库
          </h2>
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-3">
            <p className="text-sm leading-5 text-foreground">
              这将永久删除 Desktop 中的全部条目、PIN
              码和恢复材料，并清除已连接客户端缓存与解锁会话。
            </p>
            <p className="mt-2 text-sm font-medium leading-5 text-foreground">此操作无法撤销。</p>
          </div>

          <label className="mt-5 flex cursor-pointer items-start gap-2.5 text-sm leading-5 text-foreground">
            <Checkbox
              checked={acceptedRisk}
              onCheckedChange={(checked) => setAcceptedRisk(checked === true)}
              className="mt-0.5"
            />
            <span>我已了解风险，并确认重置保险库</span>
          </label>

          {error ? (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {error}
            </p>
          ) : null}

          <Button
            type="submit"
            variant="destructive"
            className="mt-6 w-full"
            disabled={!acceptedRisk || !unlocked || sessionId === undefined || pending}
          >
            {pending ? "重置中…" : "重置保险库"}
          </Button>
        </form>
      </ScreenBody>
    </Screen>
  );
}
