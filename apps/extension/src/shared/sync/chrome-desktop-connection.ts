import { createDesktopConnection } from "./desktop-connection";
import { readDesktopCredential, writeDesktopCredential } from "./desktop-credential";

export const chromeDesktopConnection = createDesktopConnection({
  readCredential: readDesktopCredential,
  writeCredential: writeDesktopCredential,
});
