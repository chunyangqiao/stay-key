import { contextBridge, ipcRenderer } from "electron";

import { CLIENT_REQUEST_CHANNEL } from "@/shared/client-messages";

import type { StayKeyBridge } from "@/shared/client-messages";

const bridge: StayKeyBridge = {
  request: (request) => ipcRenderer.invoke(CLIENT_REQUEST_CHANNEL, request),
};

contextBridge.exposeInMainWorld("stayKey", bridge);
