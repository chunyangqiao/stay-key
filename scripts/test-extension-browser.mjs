import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { WebSocketServer } from "ws";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionPath = path.join(root, "apps/extension/dist");
const headless = process.argv.includes("--headless");

const PAIRING_CODE = "ABCD2345";
const CLIENT_TOKEN = "smoke-client-token";
const PAIRING_PATH = "/v1/pairing";
const EVENTS_PATH = "/v1/events";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function findChrome() {
  const candidates = process.env.CHROME_PATH
    ? [process.env.CHROME_PATH]
    : process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : process.platform === "win32"
        ? [
            `${process.env.PROGRAMFILES}/Google/Chrome/Application/chrome.exe`,
            `${process.env["PROGRAMFILES(X86)"]}/Google/Chrome/Application/chrome.exe`,
          ]
        : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];

  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      continue;
    }
  }

  throw new Error("Chrome was not found. Set CHROME_PATH to a Chrome or Chromium executable.");
}

function runBuild() {
  const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const result = spawnSync(pnpm, ["--filter", "@stay-key/extension", "build"], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `pnpm --filter @stay-key/extension build failed with exit code ${result.status}.`,
    );
  }
}

async function readSyncServiceAddress() {
  const source = await readFile(path.join(root, "packages/protocol/src/sync-transport.ts"), "utf8");
  const envelopeSource = await readFile(
    path.join(root, "packages/protocol/src/sync-envelope.ts"),
    "utf8",
  );
  const host = /SYNC_SERVICE_HOST\s*=\s*"([^"]+)"/.exec(source)?.[1];
  const port = /SYNC_SERVICE_PORT\s*=\s*(\d+)/.exec(source)?.[1];
  const protocolVersion = /SYNC_PROTOCOL_VERSION\s*=\s*(\d+)/.exec(envelopeSource)?.[1];
  if (host === undefined || port === undefined || protocolVersion === undefined) {
    throw new Error("Could not read the sync service address and protocol version.");
  }
  return { host, port: Number(port), protocolVersion: Number(protocolVersion) };
}

async function startFakeDesktop({ host, port, protocolVersion }) {
  const pairings = [];
  const tokens = [];
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url !== PAIRING_PATH) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: "not-found" }));
      return;
    }
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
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

  const events = new WebSocketServer({ server, path: EVENTS_PATH });
  events.on("connection", (socket, request) => {
    const token = new URL(request.url ?? "/", `http://${host}`).searchParams.get("token") ?? "";
    tokens.push(token);
    if (token !== CLIENT_TOKEN) {
      socket.close();
      return;
    }
    socket.send(
      JSON.stringify({ protocolVersion, type: "ready", syncRevision: 0, authRevision: 0 }),
    );
  });

  server.listen(port, host);
  try {
    await once(server, "listening");
  } catch (error) {
    server.close();
    throw new Error(
      `The fake Desktop service could not listen on ${host}:${String(port)}. ` +
        `Quit any running Stay Key Desktop app and retry. ${error.message}`,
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

async function reservePort() {
  const { createServer } = await import("node:net");
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

class CdpConnection {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.eventListeners = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (!pending) {
          return;
        }
        this.pending.delete(message.id);
        clearTimeout(pending.timeout);
        if (message.error) {
          pending.reject(new Error(`${pending.method}: ${message.error.message}`));
        } else {
          pending.resolve(message.result ?? {});
        }
        return;
      }
      for (const listener of this.eventListeners.get(message.method) ?? []) {
        listener(message.params ?? {});
      }
    });
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    return new CdpConnection(socket);
  }

  on(method, listener) {
    const listeners = this.eventListeners.get(method) ?? [];
    listeners.push(listener);
    this.eventListeners.set(method, listeners);
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for CDP method ${method}.`));
      }, 15_000);
      this.pending.set(id, { resolve, reject, timeout, method });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.socket.close();
  }
}

async function waitForDevTools(port) {
  const deadline = Date.now() + 15_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (response.ok) {
        return await response.json();
      }
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(
    `Chrome DevTools did not become ready.${lastError ? ` ${lastError.message}` : ""}`,
  );
}

async function launchChrome() {
  const executablePath = await findChrome();
  const profileDir = await mkdtemp(path.join(tmpdir(), "stay-key-browser-"));
  const port = await reservePort();
  const args = [
    `--user-data-dir=${profileDir}`,
    `--remote-debugging-port=${port}`,
    "--enable-unsafe-extension-debugging",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
  ];
  if (headless) {
    args.push("--headless=new");
  }
  args.push("about:blank");

  const chrome = spawn(executablePath, args, {
    cwd: root,
    detached: process.platform !== "win32",
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  let spawnError;
  chrome.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-8_000);
  });
  chrome.on("error", (error) => {
    spawnError = error;
  });

  try {
    const version = await waitForDevTools(port);
    return {
      chrome,
      profileDir,
      port,
      version,
      getStderr: () => stderr,
    };
  } catch (error) {
    await stopChrome(chrome);
    await rm(profileDir, { recursive: true, force: true });
    if (spawnError) {
      throw spawnError;
    }
    throw new Error(`${error.message}\n${stderr}`);
  }
}

async function stopChrome(chrome) {
  if (!chrome || chrome.exitCode !== null || chrome.signalCode !== null) {
    return;
  }
  const signal = (name) => {
    try {
      if (process.platform === "win32") {
        chrome.kill(name);
      } else {
        process.kill(-chrome.pid, name);
      }
    } catch {
      chrome.kill(name);
    }
  };
  signal("SIGTERM");
  await Promise.race([once(chrome, "exit").catch(() => undefined), delay(3_000)]);
  if (chrome.exitCode === null && chrome.signalCode === null) {
    signal("SIGKILL");
    await Promise.race([once(chrome, "exit").catch(() => undefined), delay(1_000)]);
  }
}

async function loadExtension(browser) {
  const { id } = await browser.send("Extensions.loadUnpacked", { path: extensionPath });
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const { targetInfos } = await browser.send("Target.getTargets");
    const worker = targetInfos.find(
      (target) =>
        target.type === "service_worker" && target.url.startsWith(`chrome-extension://${id}/`),
    );
    if (worker) {
      return id;
    }
    await delay(100);
  }
  throw new Error("The Extension background service worker did not start.");
}

async function openSidePanel(browser, id, port) {
  const { targetId } = await browser.send("Target.createTarget", {
    url: `chrome-extension://${id}/src/sidepanel/index.html`,
  });
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) =>
      response.json(),
    );
    const target = targets.find((candidate) => candidate.id === targetId);
    if (target?.webSocketDebuggerUrl) {
      const page = await CdpConnection.connect(target.webSocketDebuggerUrl);
      await page.send("Runtime.enable");
      return page;
    }
    await delay(100);
  }
  throw new Error("The Extension side panel target did not become available.");
}

async function evaluate(page, expression) {
  const response = await page.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.text ?? "Browser evaluation failed.");
  }
  return response.result?.value;
}

async function waitForText(page, text) {
  const deadline = Date.now() + 15_000;
  let body = "";
  while (Date.now() < deadline) {
    body = (await evaluate(page, "document.body.innerText")) ?? "";
    if (body.includes(text)) {
      return body;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for "${text}".\n${body}`);
}

async function clickButton(page, text) {
  const clicked = await evaluate(
    page,
    `(() => {
      const button = [...document.querySelectorAll("button")].find(
        (candidate) => candidate.textContent.trim() === ${JSON.stringify(text)},
      );
      if (!button) return false;
      button.click();
      return true;
    })()`,
  );
  if (!clicked) {
    throw new Error(`Button "${text}" was not found.`);
  }
}

async function setValue(page, selector, value) {
  await evaluate(
    page,
    `(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input) throw new Error("Missing input: " + ${JSON.stringify(selector)});
      const prototype = input.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    })()`,
  );
  await delay(30);
}

async function runPairingFlow(page, desktop) {
  await waitForText(page, "连接 Desktop");

  await setValue(page, "#desktop-pairing-code", "ZZZZ9999");
  await clickButton(page, "连接 Desktop");
  await waitForText(page, "配对码不正确");

  await setValue(page, "#desktop-pairing-code", "ABCD-2345");
  await clickButton(page, "连接 Desktop");
  await waitForText(page, "已连接 Desktop");

  if (!desktop.pairings.includes(PAIRING_CODE)) {
    throw new Error(`The fake Desktop did not receive the pairing code ${PAIRING_CODE}.`);
  }
  if (!desktop.tokens.includes(CLIENT_TOKEN)) {
    throw new Error("The Extension did not open the authenticated event stream.");
  }
}

let browser;
let page;
let profileDir;
let launchedChrome;
let desktop;
let receivedSignal;

async function cleanup() {
  page?.close();
  browser?.close();
  if (launchedChrome?.chrome) {
    await stopChrome(launchedChrome.chrome);
  }
  if (profileDir) {
    await rm(profileDir, { recursive: true, force: true });
    console.log(`Cleaned temporary profile: ${profileDir}`);
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    receivedSignal = signal;
    if (launchedChrome?.chrome) {
      launchedChrome.chrome.kill("SIGTERM");
    }
  });
}

try {
  runBuild();
  desktop = await startFakeDesktop(await readSyncServiceAddress());
  const launched = await launchChrome();
  launchedChrome = launched;
  profileDir = launched.profileDir;
  browser = await CdpConnection.connect(launched.version.webSocketDebuggerUrl);
  const extensionId = await loadExtension(browser);
  page = await openSidePanel(browser, extensionId, launched.port);
  await runPairingFlow(page, desktop);
  console.log("PASS Extension pairing with a fake Desktop over loopback.");
} catch (error) {
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  if (launchedChrome?.getStderr()) {
    const stderr = launchedChrome.getStderr();
    if (stderr) {
      console.error(stderr);
    }
  }
  process.exitCode = 1;
} finally {
  await cleanup();
  await desktop?.stop();
  if (receivedSignal) {
    process.exitCode = receivedSignal === "SIGINT" ? 130 : 143;
  }
}
