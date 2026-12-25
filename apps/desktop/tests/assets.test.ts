import { expect, it } from "vitest";

import { resolveAssetUrls } from "@/main/assets";

it("开发服务下共享图标指向 Vite dev server", () => {
  const urls = resolveAssetUrls({
    devServerUrl: "http://localhost:5173",
    rendererDir: "/tmp/stay-key/.vite/renderer/main",
  });

  expect(urls).toEqual({
    brandIconUrl: "http://localhost:5173/icon128.png",
    smallIconUrl: "http://localhost:5173/icon48.png",
  });
});

it("打包后共享图标指向 renderer 目录的 file URL", () => {
  const urls = resolveAssetUrls({
    rendererDir: "/Applications/Stay Key.app/Contents/Resources/app.asar/.vite/renderer/main",
  });

  expect(urls).toEqual({
    brandIconUrl:
      "file:///Applications/Stay%20Key.app/Contents/Resources/app.asar/.vite/renderer/main/icon128.png",
    smallIconUrl:
      "file:///Applications/Stay%20Key.app/Contents/Resources/app.asar/.vite/renderer/main/icon48.png",
  });
});
