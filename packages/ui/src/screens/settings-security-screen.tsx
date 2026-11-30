import { useNavigate } from "react-router";
import { toast } from "sonner";

import { AppHeader } from "../components/app-header";
import { ReadOnlyNotice } from "../components/read-only-notice";
import { Screen, ScreenBody } from "../components/screen";
import { useReadOnly } from "../hooks/use-read-only";
import { panelPaths } from "../paths";
import { idleLockOptionsMs } from "../settings-options";
import { useStayKeyClient, useStayKeyState } from "../state";
import { SettingsOptionList } from "./settings-shell";

export function SettingsSecurityScreen() {
  const navigate = useNavigate();
  const client = useStayKeyClient();
  const idleLockMs = useStayKeyState((state) => state.settings.idleLockMs);
  const readOnly = useReadOnly();

  const patchIdle = async (nextMs: number) => {
    try {
      if (!(await client.updateSettings({ idleLockMs: nextMs }))) {
        toast.message("保存失败");
        return;
      }
      await client.touchActivity();
    } catch {
      toast.message("保存失败");
    }
  };

  return (
    <Screen>
      <AppHeader title="空闲自动锁定" onBack={() => void navigate(panelPaths.settings)} />
      <ScreenBody className="px-4 py-5">
        <p className="mb-3 text-sm text-muted-foreground">
          离开一段时间后自动锁定保险库。收起面板时计时继续。
        </p>
        {readOnly ? <ReadOnlyNotice /> : null}
        <SettingsOptionList
          name="空闲自动锁定"
          options={idleLockOptionsMs}
          value={idleLockMs}
          disabled={readOnly}
          onChange={(next) => void patchIdle(next)}
        />
      </ScreenBody>
    </Screen>
  );
}
