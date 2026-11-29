import path from "node:path";
import { pathToFileURL } from "node:url";

export type AssetLocation = {
  devServerUrl?: string;
  rendererDir: string;
};

export type AssetUrls = {
  brandIconUrl: string;
  smallIconUrl: string;
};

export function resolveAssetUrls(location: AssetLocation): AssetUrls {
  const base =
    location.devServerUrl === undefined
      ? pathToFileURL(path.join(location.rendererDir, "index.html")).href
      : `${location.devServerUrl}/`;
  return {
    brandIconUrl: new URL("icon128.png", base).href,
    smallIconUrl: new URL("icon48.png", base).href,
  };
}
