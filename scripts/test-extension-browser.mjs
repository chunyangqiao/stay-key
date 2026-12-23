import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

import {
  SYNC_PROTOCOL_VERSION,
  SYNC_SERVICE_HOST,
  SYNC_SERVICE_PATHS,
  SYNC_SERVICE_PORT,
} from "@stay-key/protocol/constants";
import { WebSocketServer } from "ws";

import {
  CdpConnection,
  clickButton,
  launchChrome,
  loadExtension,
  openSidePanel,
  setValue,
  waitForText,
} from "./smoke/browser.mjs";

const PAIRING_CODE = "ABCD2345";
const CLIENT_TOKEN = "smoke-client-token";

function runBuild() {
  const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const result = spawnSync(pnpm, ["--filter", "@stay-key/extension", "build"], {
    cwd: new URL("../", import.meta.url),
    stdio: "inherit",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Extension build failed with exit code ${result.status}.`);
  }
}

async function startFakeDesktop() {
  const pairings = [];
  const tokens = [];
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== SYNC_SERVICE_PATHS.pairing) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: "not-found" }));
      return;
    }
    let body = "";
    request.on("data", (chunk) => {
      body = `${body}${chunk}`;
    });
    request.on("end", () => {
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = undefined;
      }
      const code = typeof parsed?.code === "string" ? parsed.code : "";
      pairings.push(code);
      if (code === PAIRING_CODE) {
        response.writeHead(201, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            clientId: "smoke-client",
            clientName: "Chrome 扩展",
            token: CLIENT_TOKEN,
            pairedAt: Date.now(),
          }),
        );
        return;
      }
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: "pairing-code-invalid" }));
    });
  });
  const events = new WebSocketServer({ server, path: SYNC_SERVICE_PATHS.events });
  events.on("connection", (socket, request) => {
    const token = new URL(request.url ?? "/", `http://${SYNC_SERVICE_HOST}`).searchParams.get(
      "token",
    );
    tokens.push(token);
    if (token !== CLIENT_TOKEN) {
      socket.close();
      return;
    }
    socket.send(
      JSON.stringify({
        protocolVersion: SYNC_PROTOCOL_VERSION,
        type: "ready",
        syncRevision: 0,
        authRevision: 0,
      }),
    );
  });
  server.listen(SYNC_SERVICE_PORT, SYNC_SERVICE_HOST);
  try {
    await once(server, "listening");
  } catch (error) {
    server.close();
    throw new Error(
      `Could not start the fake Desktop service. Quit any running Stay Key Desktop app and retry. ${error.message}`,
    );
  }
  return {
    pairings,
    tokens,
    async stop() {
      for (const client of events.clients) {
        client.terminate();
      }
      await new Promise((resolve) => events.close(resolve));
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    },
  };
}

let browser;
let page;
let chrome;
let desktop;
const abort = new AbortController();

for (const [signal, code] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
]) {
  process.once(signal, () => {
    process.exitCode = code;
    abort.abort(new Error(`Interrupted by ${signal}.`));
    page?.close();
    browser?.close();
  });
}

try {
  runBuild();
  desktop = await startFakeDesktop();
  abort.signal.throwIfAborted();
  chrome = await launchChrome({
    headless: process.argv.includes("--headless"),
    signal: abort.signal,
  });
  browser = await CdpConnection.connect(chrome.version.webSocketDebuggerUrl);
  const extensionPath = fileURLToPath(new URL("../apps/extension/dist", import.meta.url));
  const id = await loadExtension(browser, extensionPath);
  page = await openSidePanel(browser, id, chrome.port);
  await waitForText(page, "连接 Desktop");
  await setValue(page, "#desktop-pairing-code", "ZZZZ9999");
  await clickButton(page, "连接 Desktop");
  await waitForText(page, "配对码不正确");
  await setValue(page, "#desktop-pairing-code", "ABCD-2345");
  await clickButton(page, "连接 Desktop");
  await waitForText(page, "已连接 Desktop");
  if (!desktop.pairings.includes(PAIRING_CODE) || !desktop.tokens.includes(CLIENT_TOKEN)) {
    throw new Error("The Extension did not pair and open the authenticated event stream.");
  }
  console.log("PASS Extension pairing with a fake Desktop over loopback.");
} catch (error) {
  console.error(error, chrome?.getStderr());
  process.exitCode ||= 1;
} finally {
  page?.close();
  browser?.close();
  await Promise.all([chrome?.stop(), desktop?.stop()]);
}
