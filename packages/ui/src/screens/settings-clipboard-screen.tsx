import { useNavigate } from "react-router";
import { toast } from "sonner";

import { clipboardClearOptionsMs } from "../settings-options";
import { useStayKeyClient, useStayKeyState } from "../state";
import { AppHeader } from "../components/app-header";
import { panelPaths } from "../paths";
import { Screen, ScreenBody } from "../components/screen";
import { SettingsOptionList } from "./settings-shell";

export function SettingsClipboardScreen() {
  const navigate = useNavigate();
  const client = useStayKeyClient();
  const clipboardClearMs = useStayKeyState((state) => state.settings.clipboardClearMs);

  const options = clipboardClearOptionsMs.map((option) => ({
    value: option.value,
    label: `${Math.round(option.value / 1000)}秒`,
  }));

  const patch = async (nextMs: number) => {
    try {
      if (!(await client.updateSettings({ clipboardClearMs: nextMs }))) {
        toast.message("保存失败");
      }
    } catch {
      toast.message("保存失败");
    }
  };

  return (
    <Screen>
      <AppHeader title="清除剪贴板" onBack={() => void navigate(panelPaths.settings)} />
      <ScreenBody className="px-4 py-5">
        <p className="mb-3 text-sm text-muted-foreground">复制后自动清除的等待时间</p>
        <SettingsOptionList
          name="清除剪贴板"
          options={options}
          value={clipboardClearMs}
          onChange={(next) => void patch(next)}
        />
      </ScreenBody>
    </Screen>
  );
}
