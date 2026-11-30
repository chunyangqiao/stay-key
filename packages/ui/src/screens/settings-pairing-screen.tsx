import { PAIRING_CODE_TTL_MS } from "@stay-key/protocol";
import * as React from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { AppHeader } from "../components/app-header";
import { Screen, ScreenBody, SectionLabel } from "../components/screen";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { getErrorMessage } from "../error-message";
import { panelPaths } from "../paths";
import { useStayKeyClient, useStayKeyState } from "../state";

const PAIRED_AT_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const PAIRING_CODE_TTL_MINUTES = Math.round(PAIRING_CODE_TTL_MS / 60_000);

function formatPairingCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function SettingsPairingScreen() {
  const navigate = useNavigate();
  const client = useStayKeyClient();
  const pairing = useStayKeyState((state) => state.pairing);
  const [now, setNow] = React.useState(() => Date.now());
  const [pending, setPending] = React.useState(false);
  const code = pairing?.code;

  React.useEffect(() => {
    if (code === undefined) {
      return;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [code]);

  if (pairing === undefined) {
    return (
      <Screen>
        <AppHeader title="已连接的设备" onBack={() => void navigate(panelPaths.settings)} />
        <ScreenBody className="px-4 py-5">
          <p className="text-sm text-muted-foreground">此客户端不支持配对码。</p>
        </ScreenBody>
      </Screen>
    );
  }

  const remainingSeconds = code ? Math.max(0, Math.ceil((code.expiresAt - now) / 1_000)) : 0;
  const expired = code !== undefined && remainingSeconds === 0;

  async function generateCode() {
    if (!client.createPairingCode) {
      toast.message("此客户端不支持配对码");
      return;
    }
    setPending(true);
    try {
      const result = await client.createPairingCode();
      if (!result.ok) {
        toast.message("配对暂不可用，无法生成配对码。");
      }
    } catch (error) {
      toast.message(getErrorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <Screen>
      <AppHeader title="已连接的设备" onBack={() => void navigate(panelPaths.settings)} />
      <ScreenBody className="px-4 py-5">
        <p className="text-sm leading-5 text-muted-foreground">
          生成配对码后，在 Chrome Extension 中输入即可授权该浏览器访问此电脑上的保险库。配对码与 PIN
          码无关，不会解锁保险库。
        </p>

        {!pairing.serviceAvailable ? (
          <Alert variant="destructive" className="mt-5">
            <AlertTitle>本地同步服务未运行</AlertTitle>
            <AlertDescription>
              Desktop 当前无法接受配对请求，请重启 Stay Key 后再试。
            </AlertDescription>
          </Alert>
        ) : pairing.credentialStorageAvailable ? (
          <>
            <div className="mt-5 rounded-xl border border-border bg-secondary/50 px-4 py-4">
              <p className="text-micro text-muted-foreground">配对码</p>
              <p
                aria-label="配对码"
                className="mt-2 font-mono text-[1.75rem] leading-9 tracking-[0.25em] text-foreground"
              >
                {code ? (expired ? "已过期" : formatPairingCode(code.value)) : "尚未生成"}
              </p>
              <p className="mt-2 text-micro leading-4 text-muted-foreground">
                {code
                  ? expired
                    ? "配对码已过期，请重新生成。"
                    : `${String(remainingSeconds)} 秒后过期，仅可使用一次。`
                  : `配对码在 ${String(PAIRING_CODE_TTL_MINUTES)} 分钟内有效，且只能使用一次。`}
              </p>
            </div>

            <Button
              type="button"
              className="mt-4 w-full"
              disabled={pending}
              onClick={() => void generateCode()}
            >
              {pending ? "生成中…" : code ? "重新生成配对码" : "生成配对码"}
            </Button>
          </>
        ) : (
          <Alert variant="destructive" className="mt-5">
            <AlertTitle>系统凭据存储不可用</AlertTitle>
            <AlertDescription>
              无法使用系统钥匙串或凭据服务保护配对凭据，因此已停用配对。请先启用系统凭据存储，再重启
              Stay Key。
            </AlertDescription>
          </Alert>
        )}

        <SectionLabel className="mt-7">已授权的客户端</SectionLabel>
        {pairing.clients.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">尚无已授权的客户端。</p>
        ) : (
          <ul className="mt-2 divide-y divide-border overflow-hidden rounded-xl border border-border bg-background">
            {pairing.clients.map((paired) => (
              <li
                key={paired.clientId}
                className="flex items-center justify-between gap-3 px-3 py-2.5"
              >
                <span className="min-w-0 truncate text-sm font-medium text-foreground">
                  {paired.clientName}
                </span>
                <span className="shrink-0 text-meta text-muted-foreground">
                  {PAIRED_AT_FORMAT.format(paired.pairedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </ScreenBody>
    </Screen>
  );
}
