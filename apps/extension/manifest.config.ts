import { defineManifest } from "@crxjs/vite-plugin";

import rootPkg from "../../package.json" with { type: "json" };
import { chromeExtensionVersion } from "../../scripts/chrome-extension-version.mjs";

export default defineManifest({
  manifest_version: 3,
  name: "Stay Key",
  description: rootPkg.description,
  version: chromeExtensionVersion(rootPkg.version),
  version_name: rootPkg.version,
  icons: {
    "16": "icon16.png",
    "32": "icon32.png",
    "48": "icon48.png",
    "128": "icon128.png",
  },
  action: {
    default_title: "Stay Key",
    default_icon: {
      "16": "icon16.png",
      "32": "icon32.png",
      "48": "icon48.png",
      "128": "icon128.png",
    },
  },
  side_panel: {
    default_path: "src/sidepanel/index.html",
  },
  background: {
    service_worker: "src/background/index.ts",
    type: "module",
  },
  permissions: [
    "sidePanel",
    "storage",
    "alarms",
    "tabs",
    "idle",
    "offscreen",
    "clipboardRead",
    "clipboardWrite",
  ],
  host_permissions: ["http://127.0.0.1/*"],
  commands: {
    _execute_action: {
      suggested_key: {
        default: "Ctrl+Shift+Y",
        mac: "Command+Shift+Y",
      },
      description: "打开 Stay Key",
    },
  },
});
