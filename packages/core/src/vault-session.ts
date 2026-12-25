import { DEFAULT_IDLE_LOCK_MS } from "./constants";
import { exportDekRaw, importDekRaw } from "./crypto";
import { loadVaultPayload } from "./vault-service";

import type { PersistedVault, VaultPayload } from "./vault-types";

export type UnlockedSessionRecord = {
  dekRaw: string;
  lastActivityAt: number;
  unlockedAt?: number;
  sessionId?: string;
};

export type VaultSessionStorage = {
  // Serialize read/modify/write across all clients of this storage.
  runExclusive<T>(action: () => Promise<T>): Promise<T>;
  read(): Promise<UnlockedSessionRecord | undefined>;
  write(record: UnlockedSessionRecord): Promise<void>;
  clear(): Promise<void>;
};

type UnlockedVault = {
  dek: CryptoKey;
  vault: PersistedVault;
  payload: VaultPayload;
};

type VaultSessionState = {
  hydrated: boolean;
  hasVault: boolean;
  unlocked: boolean;
  sessionId: string | undefined;
  vault: PersistedVault | undefined;
  dek: CryptoKey | undefined;
  payload: VaultPayload | undefined;
};

export function createVaultSession(
  storage: VaultSessionStorage,
  readVault: () => Promise<PersistedVault | undefined>,
  now: () => number = Date.now,
) {
  let state: VaultSessionState = {
    hydrated: false,
    hasVault: false,
    unlocked: false,
    sessionId: undefined,
    vault: undefined,
    dek: undefined,
    payload: undefined,
  };
  let epoch = 0;
  let unlockedAt: number | undefined;
  const listeners = new Set<(state: VaultSessionState) => void>();

  function set(patch: Partial<VaultSessionState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) {
      listener(state);
    }
  }

  function invalidate(): boolean {
    epoch += 1;
    unlockedAt = undefined;
    if (!state.unlocked) {
      return false;
    }
    set({ unlocked: false, sessionId: undefined, dek: undefined, payload: undefined });
    return true;
  }

  function isCurrent(stamp: number): boolean {
    return state.unlocked && epoch === stamp;
  }

  function idleExpired(record: UnlockedSessionRecord, idleLockMs: number, at: number): boolean {
    return at - record.lastActivityAt >= idleLockMs;
  }

  function checkActivity(touch: boolean): Promise<boolean> {
    if (touch && !state.unlocked) {
      return Promise.resolve(false);
    }
    const stamp = epoch;
    return storage.runExclusive(async () => {
      if (epoch !== stamp) {
        return false;
      }
      const record = await storage.read();
      if (!record || (state.unlocked && record.unlockedAt !== unlockedAt)) {
        return isCurrent(stamp) && invalidate();
      }
      const vault = state.vault ?? (await readVault());
      if (epoch !== stamp) {
        return false;
      }
      const at = now();
      if (idleExpired(record, vault?.settings.idleLockMs ?? DEFAULT_IDLE_LOCK_MS, at)) {
        const wasUnlocked = invalidate();
        await storage.clear();
        return wasUnlocked;
      }
      if (touch) {
        await storage.write({ ...record, lastActivityAt: at });
        if (epoch !== stamp) {
          await storage.clear();
        }
      }
      return false;
    });
  }

  return {
    getState: () => state,
    subscribe(listener: (state: VaultSessionState) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    stamp: () => epoch,
    isCurrent,

    observeRemoval(removedUnlockedAt: number | undefined): boolean {
      return state.unlocked && unlockedAt === removedUnlockedAt && invalidate();
    },

    runUnlocked<T>(stamp: number, action: (active: UnlockedVault) => Promise<T>) {
      return storage.runExclusive(async () => {
        if (!isCurrent(stamp)) {
          return undefined;
        }
        const record = await storage.read();
        if (!isCurrent(stamp)) {
          return undefined;
        }
        if (!record || record.unlockedAt !== unlockedAt) {
          invalidate();
          return undefined;
        }
        const { dek, vault, payload } = state;
        if (!dek || !vault || !payload) {
          return undefined;
        }
        if (idleExpired(record, vault.settings.idleLockMs, now())) {
          invalidate();
          await storage.clear();
          return undefined;
        }
        return action({ dek, vault, payload });
      });
    },

    hydrate(): Promise<void> {
      const stamp = epoch;
      return storage.runExclusive(async () => {
        if (state.unlocked) {
          return;
        }
        const vault = await readVault();
        const locked = {
          hydrated: true,
          hasVault: vault !== undefined,
          vault,
          sessionId: undefined,
        };
        const record = await storage.read();
        if (record && vault && epoch === stamp) {
          const idleLockMs = vault.settings.idleLockMs;
          if (!idleExpired(record, idleLockMs, now())) {
            let restored: UnlockedVault | undefined;
            let sessionId = record.sessionId;
            try {
              if (!sessionId) {
                sessionId = crypto.randomUUID();
                await storage.write({ ...record, sessionId });
              }
              const dek = await importDekRaw(record.dekRaw);
              restored = { dek, vault, payload: await loadVaultPayload(dek, vault) };
            } catch {
              console.warn("Could not restore the unlocked vault session.");
            }
            if (restored && epoch === stamp && !idleExpired(record, idleLockMs, now())) {
              unlockedAt = record.unlockedAt;
              set({ ...locked, ...restored, unlocked: true, sessionId });
              return;
            }
          }
        }
        if (record) {
          await storage.clear();
        }
        set(locked);
      });
    },

    async setUnlockedSession(
      { dek, vault, payload }: UnlockedVault,
      stamp: number,
      verify?: () => Promise<boolean>,
    ): Promise<boolean> {
      if (epoch !== stamp) {
        return false;
      }
      const dekRaw = await exportDekRaw(dek);
      return storage.runExclusive(async () => {
        if (verify !== undefined && !(await verify())) {
          return false;
        }
        if (epoch !== stamp) {
          return false;
        }
        const at = now();
        const sessionId = crypto.randomUUID();
        await storage.write({ dekRaw, lastActivityAt: at, unlockedAt: at, sessionId });
        if (epoch !== stamp) {
          await storage.clear();
          return false;
        }
        unlockedAt = at;
        set({ dek, vault, payload, hasVault: true, unlocked: true, sessionId });
        return true;
      });
    },

    /** Runs after the session is cleared, before another operation can read the stored vault. */
    lock(afterClear?: () => Promise<void>): Promise<void> {
      invalidate();
      return storage.runExclusive(async () => {
        await storage.clear();
        await afterClear?.();
      });
    },

    checkIdleLock: () => checkActivity(false),
    touchActivity: () => checkActivity(true),

    applyPayload(payload: VaultPayload, vault: PersistedVault, stamp: number): boolean {
      if (!isCurrent(stamp)) {
        return false;
      }
      set({ payload, vault });
      return true;
    },

    applyVault(vault: PersistedVault, stamp: number): boolean {
      if (!isCurrent(stamp)) {
        return false;
      }
      set({ vault });
      return true;
    },

    /** Re-decrypts a remotely committed vault with the in-memory key; a foreign key invalidates the session. */
    async applyRemoteVault(vault: PersistedVault): Promise<boolean> {
      const stamp = epoch;
      return storage.runExclusive(async () => {
        if (epoch !== stamp || !state.unlocked || !state.dek) {
          return false;
        }
        try {
          const payload = await loadVaultPayload(state.dek, vault);
          if (epoch !== stamp) {
            return false;
          }
          set({ vault, payload });
          return true;
        } catch {
          if (epoch === stamp) {
            invalidate();
            await storage.clear();
          }
          return false;
        }
      });
    },
  };
}
