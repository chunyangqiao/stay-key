import { useNavigate } from "react-router";
import { toast } from "sonner";

import { Button } from "../components/ui/button";
import { panelPaths } from "../paths";
import { useStayKeyClient, useStayKeyState } from "../state";

export function WelcomeScreen() {
  const navigate = useNavigate();
  const client = useStayKeyClient();
  const { appInfo } = useStayKeyState();

  const connectExtension = async () => {
    try {
      await client.authorizeMigration?.();
      navigate(panelPaths.settingsPairing);
    } catch (error) {
      toast.message(error instanceof Error ? error.message : "无法授权迁移");
    }
  };

  return (
    <div className="flex h-full flex-col px-4 pb-16">
      <div className="flex flex-1 flex-col items-center justify-center">
        <img src={appInfo.brandIconUrl} alt="" width={56} height={56} className="size-14" />
        <h1 className="mt-6 text-title font-normal text-foreground">Stay Key</h1>
        <p className="mt-2 max-w-[24rem] text-center text-sm leading-5 text-muted-foreground">
          本机密文保管账号与密码。
        </p>
        <Button className="mt-8 w-full" onClick={() => void navigate(panelPaths.setupPin)}>
          开始设置
        </Button>
        {client.authorizeMigration && client.createPairingCode ? (
          <Button
            type="button"
            variant="outline"
            className="mt-3 w-full"
            onClick={() => void connectExtension()}
          >
            授权 Extension 迁移
          </Button>
        ) : null}
      </div>
    </div>
  );
}
