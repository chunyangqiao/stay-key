import { Menu, Tray, nativeImage } from "electron";

import trayIcon from "@stay-key/assets/icons/icon16.png";

export type TrayActions = {
  show(): void;
  quit(): void;
};

export function createTray(actions: TrayActions): Tray {
  const tray = new Tray(nativeImage.createFromDataURL(trayIcon));
  tray.setToolTip("Stay Key");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "打开 Stay Key", click: () => actions.show() },
      { type: "separator" },
      { label: "退出 Stay Key", click: () => actions.quit() },
    ]),
  );
  tray.on("click", () => actions.show());
  return tray;
}
