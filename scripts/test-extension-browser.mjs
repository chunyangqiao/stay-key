import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionPath = path.join(root, "apps/extension/dist");
const headless = process.argv.includes("--headless");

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
  const result = spawnSync(pnpm, ["build"], {
    cwd: root,
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`pnpm build failed with exit code ${result.status}.`);
  }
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

async function clickRiskCheckbox(page) {
  const clicked = await evaluate(
    page,
    `(() => {
      const label = [...document.querySelectorAll("label")].find((candidate) =>
        candidate.textContent.includes("我已了解风险"),
      );
      if (!label) return false;
      label.click();
      return true;
    })()`,
  );
  if (!clicked) {
    throw new Error("The onboarding risk checkbox was not found.");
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

async function enterPin(page, prefix) {
  for (let index = 0; index < 6; index++) {
    await setValue(page, `#${prefix}${index === 0 ? "" : `-${index}`}`, "123456"[index]);
  }
}

async function runSmokeFlow(page) {
  await waitForText(page, "开始设置");
  await clickButton(page, "开始设置");
  await waitForText(page, "设置 PIN 码");
  await enterPin(page, "setup-pin");
  await clickButton(page, "下一步");
  await waitForText(page, "设置安全提示问题");
  await setValue(page, "#recovery-question", "First pet");
  await setValue(page, "#recovery-answer", "Mochi the cat");
  await clickRiskCheckbox(page);
  await clickButton(page, "完成设置");
  await waitForText(page, "保存密码");

  await clickButton(page, "保存密码");
  await waitForText(page, "保存当前站点账号");
  await setValue(page, "#entry-host", "example.com");
  await setValue(page, "#entry-username", "alice");
  await setValue(page, "#entry-password", "secret");
  await clickButton(page, "保存");
  await waitForText(page, "example.com");

  await evaluate(page, "document.querySelector('button[aria-label=\"设置\"]').click()");
  await waitForText(page, "立即锁定");
  await clickButton(page, "立即锁定");
  const lockedBody = await waitForText(page, "保险库已锁定");
  if (lockedBody.includes("立即锁定")) {
    throw new Error("Protected settings remained visible after locking.");
  }

  await enterPin(page, "unlock-pin");
  const unlockedBody = await waitForText(page, "example.com");
  if (unlockedBody.includes("立即锁定")) {
    throw new Error("Settings history was restored after unlocking.");
  }
}

let browser;
let page;
let profileDir;
let launchedChrome;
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
  const launched = await launchChrome();
  launchedChrome = launched;
  profileDir = launched.profileDir;
  browser = await CdpConnection.connect(launched.version.webSocketDebuggerUrl);
  const extensionId = await loadExtension(browser);
  page = await openSidePanel(browser, extensionId, launched.port);
  await runSmokeFlow(page);
  console.log("PASS Extension onboarding, entry creation, lock, and unlock flow.");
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
  if (receivedSignal) {
    process.exitCode = receivedSignal === "SIGINT" ? 130 : 143;
  }
}
