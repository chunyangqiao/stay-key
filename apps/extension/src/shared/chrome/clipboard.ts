export const CLIPBOARD_TARGET = "offscreen-clipboard";
const DOCUMENT_PATH = "src/offscreen/clipboard.html";

declare const clients: {
  matchAll(options: { includeUncontrolled: boolean }): Promise<{ url: string }[]>;
};

let opening: Promise<void> | undefined;

async function ensureDocument(): Promise<void> {
  const documentUrl = chrome.runtime.getURL(DOCUMENT_PATH);
  const exists =
    typeof chrome.runtime.getContexts === "function"
      ? (
          await chrome.runtime.getContexts({
            contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
            documentUrls: [documentUrl],
          })
        ).length > 0
      : (await clients.matchAll({ includeUncontrolled: true })).some(
          ({ url }) => url === documentUrl,
        );
  if (!exists) {
    await chrome.offscreen.createDocument({
      url: DOCUMENT_PATH,
      reasons: [chrome.offscreen.Reason.CLIPBOARD],
      justification: "Copy vault entries and clear them after the configured delay.",
    });
  }
}

export async function copySecret(value: string, clearAfterMs: number): Promise<void> {
  opening ??= ensureDocument();
  try {
    await opening;
  } finally {
    opening = undefined;
  }
  const copied: unknown = await chrome.runtime.sendMessage({
    target: CLIPBOARD_TARGET,
    value,
    clearAfterMs,
  });
  if (copied !== true) {
    throw new Error("无法写入剪贴板");
  }
}
