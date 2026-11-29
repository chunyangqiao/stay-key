export type AppLifecyclePorts = {
  hideWindow(): void;
  showWindow(): void;
  setDockVisible(visible: boolean): void;
  quitApp(): void;
};

export type AppLifecycle = {
  interceptClose(): boolean;
  show(): void;
  beginQuit(): void;
  quit(): void;
};

export function createAppLifecycle(ports: AppLifecyclePorts): AppLifecycle {
  let quitting = false;
  return {
    interceptClose() {
      if (quitting) {
        return false;
      }
      ports.hideWindow();
      ports.setDockVisible(false);
      return true;
    },
    show() {
      ports.showWindow();
      ports.setDockVisible(true);
    },
    beginQuit() {
      quitting = true;
    },
    quit() {
      quitting = true;
      ports.quitApp();
    },
  };
}
