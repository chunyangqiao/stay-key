import { parseEntryFile, planImport } from "@stay-key/core";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "../components/confirm-dialog";
import { SectionLabel } from "../components/screen";
import { getErrorMessage } from "../error-message";
import { useReadOnly } from "../hooks/use-read-only";
import { useStayKeyClient, useStayKeyState } from "../state";
import { SettingsActionRow, SettingsGroup } from "./settings-shell";

import type { EntryFileIssue, ImportPlan, VaultEntry } from "@stay-key/core";

function isCancelled(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

type DialogState =
  | { kind: "export"; sessionId: string }
  | { kind: "import"; plan: ImportPlan; sessionId: string; baseEntries: VaultEntry[] };

const EXPORT_WARNING = "导出的文件包含明文密码。保存之后，锁定保险库不会加密这份文件。";

const entryFileIssueMessages: Record<EntryFileIssue, string> = {
  "invalid-json": "不是合法的 JSON",
  "unsupported-version": "版本不受支持",
  "missing-fields": "有条目缺少站点、账号或密码",
  "bad-tags": "标签格式不对",
};

function importConfirmMessage(plan: ImportPlan): string {
  return `将新增 ${plan.added} 条条目，跳过 ${plan.skipped} 条完全相同的条目。不会覆盖或删除已有条目。`;
}

function importSuccessMessage(plan: ImportPlan): string {
  return `已新增 ${plan.added} 条，跳过 ${plan.skipped} 条。`;
}

function importNoNewMessage(skipped: number): string {
  if (skipped === 0) {
    return "没有新条目。";
  }
  return `没有新条目，已跳过 ${skipped} 条。`;
}

export function SettingsEntryFileSection() {
  const client = useStayKeyClient();
  const { unlocked } = useStayKeyState();
  const readOnly = useReadOnly();
  const [dialog, setDialog] = React.useState<DialogState | undefined>();
  const [busy, setBusy] = React.useState(false);
  const busyRef = React.useRef(false);

  React.useEffect(() => {
    if (!unlocked) {
      setDialog(undefined);
    }
  }, [unlocked]);

  async function withBusy(action: () => Promise<void>): Promise<void> {
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      await action();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function startImport() {
    await withBusy(async () => {
      const sessionId = client.getSnapshot().sessionId;
      if (sessionId === undefined) {
        return;
      }
      try {
        const text = await client.readEntryFile(sessionId);
        const snapshot = client.getSnapshot();
        if (text === undefined || snapshot.sessionId !== sessionId) {
          return;
        }
        const parsed = parseEntryFile(text);
        if (!parsed.ok) {
          toast.message(entryFileIssueMessages[parsed.issue]);
          return;
        }
        const plan = planImport(snapshot.entries, parsed.entries, new Date().toISOString());
        if (plan.added === 0) {
          toast.message(importNoNewMessage(plan.skipped));
          return;
        }
        setDialog({ kind: "import", plan, sessionId, baseEntries: snapshot.entries });
      } catch (error) {
        if (!isCancelled(error)) {
          toast.message("读取条目文件失败");
        }
      }
    });
  }

  async function confirmExport() {
    if (dialog?.kind !== "export") {
      return;
    }
    const { sessionId } = dialog;
    await withBusy(async () => {
      try {
        if (await client.isAuthorized(sessionId)) {
          await client.writeEntryFile(sessionId);
        }
      } catch (error) {
        if (!isCancelled(error)) {
          toast.message("保存失败");
        }
      } finally {
        setDialog(undefined);
      }
    });
  }

  async function confirmImport() {
    if (dialog?.kind !== "import") {
      return;
    }
    const { plan, sessionId, baseEntries } = dialog;
    await withBusy(async () => {
      try {
        if (!(await client.saveEntries(plan.entries, sessionId, baseEntries))) {
          setDialog(undefined);
          return;
        }
        toast.message(importSuccessMessage(plan));
        setDialog(undefined);
      } catch (error) {
        toast.message(getErrorMessage(error, "保存失败"));
        setDialog(undefined);
      }
    });
  }

  return (
    <>
      <SectionLabel className="mt-6">数据</SectionLabel>
      <SettingsGroup className="mt-2">
        <SettingsActionRow
          label="导出条目"
          disabled={busy}
          onClick={() => {
            const sessionId = client.getSnapshot().sessionId;
            if (sessionId !== undefined) {
              setDialog({ kind: "export", sessionId });
            }
          }}
        />
        <SettingsActionRow
          label="导入条目"
          disabled={busy || readOnly}
          onClick={() => {
            void startImport();
          }}
        />
      </SettingsGroup>
      {dialog?.kind === "export" ? (
        <ConfirmDialog
          title="导出条目"
          body={EXPORT_WARNING}
          confirmLabel="继续导出"
          busy={busy}
          onCancel={() => setDialog(undefined)}
          onConfirm={() => {
            void confirmExport();
          }}
        />
      ) : null}
      {dialog?.kind === "import" ? (
        <ConfirmDialog
          title="导入条目"
          body={importConfirmMessage(dialog.plan)}
          confirmLabel="导入"
          busy={busy}
          onCancel={() => setDialog(undefined)}
          onConfirm={() => {
            void confirmImport();
          }}
        />
      ) : null}
    </>
  );
}
