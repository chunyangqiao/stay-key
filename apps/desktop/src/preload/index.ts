import { contextBridge, ipcRenderer } from "electron";

import { CLIENT_EVENT_CHANNEL, CLIENT_REQUEST_CHANNEL } from "@/shared/client-messages";

import type { StayKeyBridge } from "@/shared/client-messages";

const bridge: StayKeyBridge = {
  request: (request) => ipcRenderer.invoke(CLIENT_REQUEST_CHANNEL, request),
  onState(listener) {
    const relay = (_event: Electron.IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on(CLIENT_EVENT_CHANNEL, relay);
    return () => {
      ipcRenderer.removeListener(CLIENT_EVENT_CHANNEL, relay);
    };
  },
};

contextBridge.exposeInMainWorld("stayKey", bridge);
