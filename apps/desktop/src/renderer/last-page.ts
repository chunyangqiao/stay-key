import { stageDefaultAppPath } from "@stay-key/ui/paths";

import type { StayKeyBridge } from "@/shared/client-messages";
import type { StayKeyClient } from "@stay-key/ui/client";

export type LastPagePreference = {
  load(): Promise<void>;
  restoreOnUnlock(client: StayKeyClient): () => void;
  onAppPathChange(path: string): void;
};

export function createLastPagePreference(bridge: StayKeyBridge): LastPagePreference {
  let saved: string | undefined;

  async function save(path: string): Promise<void> {
    try {
      const response = await bridge.request({ type: "save-last-page", path });
      if (response.ok && response.result === true) {
        saved = path;
      }
    } catch {
      // A lost preference write must not surface as an app error.
    }
  }

  return {
    async load() {
      try {
        const response = await bridge.request({ type: "get-last-page" });
        if (response.ok && typeof response.result === "string") {
          saved = response.result;
        }
      } catch {
        // A preference read must never block the vault UI.
      }
    },
    restoreOnUnlock(client) {
      let wasUnlocked = client.getSnapshot().unlocked;
      // Staging must happen inside the publish call, before React reads the snapshot.
      return client.subscribe(() => {
        const unlocked = client.getSnapshot().unlocked;
        if (unlocked && !wasUnlocked && saved !== undefined) {
          stageDefaultAppPath(saved);
        }
        wasUnlocked = unlocked;
      });
    },
    onAppPathChange(path) {
      void save(path);
    },
  };
}
