import { stageAppPath } from "@stay-key/ui/paths";

import type { StayKeyClient } from "@stay-key/ui/client";
import type { StayKeyBridge } from "@/shared/client-messages";

export type LastPagePreference = {
  load(): Promise<void>;
  restoreOnUnlock(client: StayKeyClient): () => void;
  onAppPathChange(path: string): void;
};

export function createLastPagePreference(bridge: StayKeyBridge): LastPagePreference {
  let saved: string | undefined;

  return {
    async load() {
      const response = await bridge.request({ type: "get-last-page" });
      if (response.ok && typeof response.result === "string") {
        saved = response.result;
      }
    },
    restoreOnUnlock(client) {
      let wasUnlocked = client.getSnapshot().unlocked;
      // Staging must happen inside the publish call, before React reads the snapshot.
      return client.subscribe(() => {
        const unlocked = client.getSnapshot().unlocked;
        if (unlocked && !wasUnlocked && saved !== undefined) {
          stageAppPath(saved);
        }
        wasUnlocked = unlocked;
      });
    },
    onAppPathChange(path) {
      void bridge
        .request({ type: "save-last-page", path })
        .then((response) => {
          if (response.ok && response.result === true) {
            saved = path;
          }
        })
        .catch(() => undefined);
    },
  };
}
