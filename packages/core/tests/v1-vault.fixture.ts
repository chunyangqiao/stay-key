import type { PersistedVault } from "../src";

/** A v1 vault produced by the original Extension implementation; its shape must never change. */
export const legacyVaultV1: PersistedVault = {
  version: 1,
  masterSalt: "CkHRjvWwJzPM332ibt6JjQ==",
  recoverySalt: "UdzQoy0CT/F/mPBJb0U54A==",
  recoveryQuestion: "第一只宠物的名字",
  wrappedDekByMaster: {
    iv: "WzzggtxJ5wVZ+5cx",
    ciphertext: "ekIEb7+Y/g2j0qbHsvCFU92RBFN6oyLuWPsD65kHjKNKvx1aMPeWQ+Rh+R/ATFG5",
  },
  wrappedDekByRecovery: {
    iv: "jqjJFBM1VM+Q5F4X",
    ciphertext: "UTKqHvMcNE71A1k64IVcYUaFJiQrGgAKL+EjlK9Pu+IazQLT4kKKFW8Ul4tYepup",
  },
  payload: {
    iv: "yY9coqqktfgfpAYX",
    ciphertext:
      "SregadPpePiydyXwlbZTiUs2Wkf1koAefdPuK2oCAzKba9Agu8QEd4ZGSaCE7GcLAPIqEHcoAJ2AuyitaOmrZ/61yhG0MnXv3jDZuRtEb+z8bMUmwn/gSROqM2fJyMnw4oXkJhfrKuEUhE7Hwxddo2MjxPT+QoQ/y6mcn6Y8U8+MTMEEbvVwiLRKx6t2M06jmQW+RJv/ukxOIVKLesYEKQjKAKRMQR7VBHMt",
  },
  masterFailCount: 0,
  recoveryFailCount: 0,
  settings: {
    idleLockMs: 120000,
    clipboardClearMs: 30000,
    listMaskEnabled: true,
    currentSiteSegmentEnabled: true,
  },
};
