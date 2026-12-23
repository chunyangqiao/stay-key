import { PAIRING_CODE_TTL_MS } from "@stay-key/protocol";
import * as React from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";

import { AppHeader } from "../components/app-header";
import { DesktopPairingForm } from "../components/desktop-pairing-form";
import { PairedClientRow } from "../components/paired-client-row";
import { ReadOnlyNotice } from "../components/read-only-notice";
import { Screen, ScreenBody, SectionLabel } from "../components/screen";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { getErrorMessage } from "../error-message";
import { panelPaths } from "../paths";
import { useStayKeyClient, useStayKeyState } from "../state";

import type { MigrationDecision, MigrationFailureReason, MigrationState } from "../client";

const PAIRING_CODE_TTL_MINUTES = Math.round(PAIRING_CODE_TTL_MS / 60_000);
const MIGRATION_POLL_MS = 2_000;

const MIGRATION_FAILURE_MESSAGE: Record<MigrationFailureReason, string> = {
  busy: "Desktop 正在处理另一台设备的迁移请求，请稍后重试。",
  declined: "Desktop 选择保留自己的保险库。本机保险库未改动。",
  cancelled: "Desktop 取消了这次迁移。本机保险库未改动。",
  invalid: "Desktop 拒绝了迁移请求或已不再认识它。本机保险库未改动，可重新发起迁移。",
  incompatible: "同步协议不兼容，请升级 Desktop 与扩展后重试。本机保险库未改动。",
  unavailable: "无法连接 Desktop，或 Desktop 暂时无法接收迁移。本机保险库未改动。",
};

function formatPairingCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function MigrationPanel({ migration }: { migration: MigrationState }) {
  const client = useStayKeyClient();
  const [pending, setPending] = React.useState(false);

  React.useEffect(() => {
    if (migration.status !== "pending" || !client.refreshMigration) {
      return;
    }
    const refresh = () => {
      void client.refreshMigration?.().catch(() => undefined);
    };
    refresh();
    const timer = setInterval(refresh, MIGRATION_POLL_MS);
    return () => clearInterval(timer);
  }, [client, migration.status]);

  async function retry() {
    if (!client.retryMigration) {
      return;
    }
    setPending(true);
    try {
      await client.retryMigration();
    } catch (error) {
      toast.message(getErrorMessage(error));
    } finally {
      setPending(false);
    }
  }

  if (migration.status === "required") {
    return (
      <>
        <h2 className="mt-6 text-title font-normal text-foreground">迁移现有保险库</h2>
        <p className="mt-2 text-sm leading-5 text-muted-foreground">
          此浏览器已有保险库。连接 Desktop 后，Desktop 会先验证并暂存完整的加密保险库；只有你在
          Desktop 确认来源后，两边才会切换。迁移完成前，本机保险库不会被删除。
        </p>

        <DesktopPairingForm />

        <p className="mt-3 text-sm leading-5 text-muted-foreground">
          配对码与 PIN 码无关，不会解锁保险库，且只能使用一次。
        </p>
      </>
    );
  }

  if (migration.status === "pending") {
    return (
      <>
        <h2 className="mt-6 text-title font-normal text-foreground">等待 Desktop 确认</h2>
        <p className="mt-2 text-sm leading-5 text-muted-foreground">
          已将完整加密保险库交给 Desktop 暂存。请在 Desktop 的「设置 →
          已连接的设备」中确认初始权威来源。
        </p>
        <p className="mt-2 text-sm leading-5 text-muted-foreground">
          此页面会自动检查确认结果。确认前，本机保险库保持原样。
        </p>
        <Button
          type="button"
          variant="outline"
          className="mt-4 w-full"
          disabled={!client.refreshMigration}
          onClick={() => void client.refreshMigration?.().catch(() => undefined)}
        >
          重新检查
        </Button>
      </>
    );
  }

  if (migration.status === "failed") {
    return (
      <>
        <h2 className="mt-6 text-title font-normal text-foreground">迁移未完成</h2>
        <Alert variant="destructive" className="mt-4">
          <AlertDescription className="text-destructive">
            {MIGRATION_FAILURE_MESSAGE[migration.reason]}
          </AlertDescription>
        </Alert>
        <Button
          type="button"
          className="mt-4 w-full"
          disabled={pending || !client.retryMigration}
          onClick={() => void retry()}
        >
          {pending ? "正在重试…" : "重新发起迁移"}
        </Button>
      </>
    );
  }

  return (
    <>
      <h2 className="mt-6 text-title font-normal text-foreground">迁移已完成</h2>
      <p className="mt-2 text-sm leading-5 text-muted-foreground">
        {migration.source === "extension"
          ? "Desktop 已采用此浏览器的保险库。此浏览器将作为 Desktop 的加密缓存继续使用。"
          : "已保留 Desktop 保险库，此浏览器改用 Desktop 的数据。请使用 Desktop 的 PIN 码解锁。"}
      </p>
      {migration.source === "desktop" ? (
        <p className="mt-2 text-sm leading-5 text-muted-foreground">
          迁移前的本机保险库仍保留为加密回退副本。
        </p>
      ) : null}
    </>
  );
}

function PendingMigrationCard({
  migration,
  hasVault,
}: {
  migration: MigrationState;
  hasVault: boolean;
}) {
  const client = useStayKeyClient();
  const [pending, setPending] = React.useState(false);

  if (migration.status !== "pending" || !client.resolveMigration) {
    return null;
  }

  async function resolve(decision: MigrationDecision) {
    if (!client.resolveMigration) {
      return;
    }
    setPending(true);
    try {
      const resolved = await client.resolveMigration(decision);
      if (!resolved) {
        toast.message("无法完成迁移确认。");
        return;
      }
      if (decision === "adopt-extension") {
        toast.message("已采用扩展保险库，请使用该保险库的 PIN 码重新解锁。");
      } else if (decision === "keep-desktop") {
        toast.message("已保留 Desktop 保险库，扩展将改用此电脑的数据。");
      } else {
        toast.message("已取消迁移请求。");
      }
    } catch (error) {
      toast.message(getErrorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <Alert className="mt-5">
      <AlertTitle>Chrome 扩展请求迁移保险库</AlertTitle>
      <AlertDescription>
        {migration.clientName ?? "Chrome 扩展"} 已将完整的加密保险库交给此电脑暂存。
        {hasVault
          ? "此电脑也有保险库，请选择最初的权威来源；未选中的加密副本会保留用于回退。"
          : "此电脑尚无保险库，确认后将采用扩展的保险库。"}
      </AlertDescription>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={pending}
          onClick={() => void resolve("adopt-extension")}
        >
          {hasVault ? "使用扩展保险库" : "迁移扩展保险库"}
        </Button>
        {hasVault ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => void resolve("keep-desktop")}
          >
            保留 Desktop 保险库
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => void resolve("cancel")}
        >
          取消
        </Button>
      </div>
      {hasVault ? (
        <p className="mt-2 text-sm leading-5 text-muted-foreground">
          采用扩展保险库会锁定当前的 Desktop 会话，之后需要输入扩展保险库的 PIN 码才能解锁。
        </p>
      ) : null}
    </Alert>
  );
}

export function SettingsPairingScreen() {
  const navigate = useNavigate();
  const client = useStayKeyClient();
  const pairing = useStayKeyState((state) => state.pairing);
  const migration = useStayKeyState((state) => state.migration);
  const hasVault = useStayKeyState((state) => state.hasVault);
  const sync = useStayKeyState((state) => state.sync);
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
        <AppHeader title="迁移到 Desktop" onBack={() => void navigate(panelPaths.settings)} />
        <ScreenBody className="px-4 py-5">
          {migration?.status === "completed" ? (
            <>
              <h2 className="mt-6 text-title font-normal text-foreground">重新连接 Desktop</h2>
              {sync.status !== "unpaired" ? (
                <ReadOnlyNotice>Desktop 连接已建立或正在恢复，无需重新配对。</ReadOnlyNotice>
              ) : null}
              <p className="mt-2 text-sm leading-5 text-muted-foreground">
                此浏览器仍有加密缓存，可在重新配对前只读访问。请输入新的配对码恢复同步。
              </p>
              <DesktopPairingForm disabled={sync.status !== "unpaired"} />
            </>
          ) : migration === undefined ? (
            <p className="text-sm text-muted-foreground">此客户端不支持配对码。</p>
          ) : (
            <MigrationPanel migration={migration} />
          )}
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
      <AppHeader
        title="已连接的设备"
        onBack={() => void navigate(hasVault ? panelPaths.settings : panelPaths.welcome)}
      />
      <ScreenBody className="px-4 py-5">
        <p className="text-sm leading-5 text-muted-foreground">
          生成配对码后，在 Chrome Extension 中输入即可授权该浏览器访问此电脑上的保险库。配对码与 PIN
          码无关，不会解锁保险库。
        </p>

        {migration === undefined ? null : (
          <PendingMigrationCard migration={migration} hasVault={hasVault} />
        )}

        {!pairing.credentialStorageAvailable ? (
          <Alert variant="destructive" className="mt-5">
            <AlertTitle>系统凭据存储不可用</AlertTitle>
            <AlertDescription>
              无法使用系统钥匙串或凭据服务保护配对凭据，因此已停用配对。请先启用系统凭据存储，再重启
              Stay Key。
            </AlertDescription>
          </Alert>
        ) : !pairing.serviceAvailable ? (
          <Alert variant="destructive" className="mt-5">
            <AlertTitle>本地同步服务未运行</AlertTitle>
            <AlertDescription>
              Desktop 当前无法接受配对请求，请重启 Stay Key 后再试。
            </AlertDescription>
          </Alert>
        ) : (
          <>
            <div className="mt-5 rounded-xl border border-border bg-secondary/50 px-4 py-4">
              <p className="text-micro text-muted-foreground">配对码</p>
              <p
                aria-label="配对码"
                className="mt-2 text-card-title font-medium tracking-[0.25em] text-foreground"
              >
                {code ? (expired ? "已过期" : formatPairingCode(code.value)) : "尚未生成"}
              </p>
              <p className="mt-2 text-sm leading-5 text-muted-foreground">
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
              variant={migration?.status === "pending" ? "outline" : "default"}
              disabled={pending}
              onClick={() => void generateCode()}
            >
              {pending ? "生成中…" : code ? "重新生成配对码" : "生成配对码"}
            </Button>
          </>
        )}

        <SectionLabel className="mt-7">已授权的客户端</SectionLabel>
        {pairing.clients.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">尚无已授权的客户端。</p>
        ) : (
          <ul className="mt-2 divide-y divide-border overflow-hidden rounded-xl border border-border bg-background">
            {pairing.clients.map((paired) => (
              <PairedClientRow
                key={paired.clientId}
                paired={paired}
                canManage={pairing.credentialStorageAvailable}
              />
            ))}
          </ul>
        )}
      </ScreenBody>
    </Screen>
  );
}
