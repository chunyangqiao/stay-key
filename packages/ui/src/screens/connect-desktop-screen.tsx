import { DesktopPairingForm } from "../components/desktop-pairing-form";
import { Screen, ScreenBody } from "../components/screen";
import { useStayKeyState } from "../state";

import type { SyncStatus } from "../client";

function PairingForm() {
  return (
    <>
      <h2 className="mt-6 text-title font-semibold text-foreground">连接 Desktop</h2>
      <p className="mt-2 text-sm leading-5 text-muted-foreground">
        保险库由 Desktop 保存。请在 Desktop 的设置中生成配对码，再在此输入，以授权这个浏览器。
      </p>

      <DesktopPairingForm />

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
