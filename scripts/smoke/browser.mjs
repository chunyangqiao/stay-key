import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(description, read, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const result = await read();
    if (result) {
      return result;
    }
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}.`);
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

export class CdpConnection {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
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
    });
    socket.addEventListener("close", () => {
      for (const { reject, timeout, method } of this.pending.values()) {
        clearTimeout(timeout);
        reject(new Error(`CDP disconnected while waiting for ${method}.`));
      }
      this.pending.clear();
    });
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("CDP connection failed.")), {
        once: true,
      });
    });
    return new CdpConnection(socket);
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

export async function launchChrome({ headless = false, profileDir, signal } = {}) {
  const executablePath = await findChrome();
  const directory = profileDir ?? (await mkdtemp(path.join(tmpdir(), "stay-key-browser-")));
  try {
    const launched = await launchBrowser(
      executablePath,
      [
        `--user-data-dir=${directory}`,
        "--enable-unsafe-extension-debugging",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        ...(process.platform === "darwin" ? ["--use-mock-keychain"] : ["--password-store=basic"]),
        ...(headless ? ["--headless=new"] : []),
        "about:blank",
      ],
      signal,
    );
    return {
      ...launched,
      async stop() {
        await launched.stop();
        if (profileDir === undefined) {
          await rm(directory, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    if (profileDir === undefined) {
      await rm(directory, { recursive: true, force: true });
    }
    throw error;
  }
}

export async function launchBrowser(executablePath, args, signal) {
  signal?.throwIfAborted();
  const port = await reservePort();
  const child = spawn(
    executablePath,
    [`--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1", ...args],
    {
      detached: process.platform !== "win32",
      stdio: ["ignore", "ignore", "pipe"],
      signal,
    },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-8_000);
  });
  const exited = new Promise((_, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      reject(new Error(`Browser exited before CDP was ready (${code ?? signal}).`)),
    );
  });

  try {
    const version = await Promise.race([waitForDevTools(port), exited]);
    return {
      pid: child.pid,
      port,
      version,
      stop: () => stopProcess(child),
      getStderr: () => stderr,
    };
  } catch (error) {
    await stopProcess(child);
    throw new Error(`${error.message}\n${stderr}`);
  }
}

async function stopProcess(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  const signal = (name) => {
    try {
      if (process.platform === "win32") {
        child.kill(name);
      } else {
        process.kill(-child.pid, name);
      }
    } catch {
      child.kill(name);
    }
  };
  signal("SIGTERM");
  await Promise.race([once(child, "exit"), delay(3_000)]);
  if (child.exitCode === null && child.signalCode === null) {
    signal("SIGKILL");
    await Promise.race([once(child, "exit"), delay(1_000)]);
  }
}

export async function loadExtension(browser, extensionPath) {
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

export async function openSidePanel(browser, id, port) {
  const { targetId } = await browser.send("Target.createTarget", {
    url: `chrome-extension://${id}/src/sidepanel/index.html`,
  });
  return connectPage(port, (candidate) => candidate.id === targetId);
}

export async function connectPage(port, matches) {
  const target = await waitFor("a CDP page", async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(1_000),
    });
    return (await response.json()).find(matches);
  });
  const page = await CdpConnection.connect(target.webSocketDebuggerUrl);
  page.targetId = target.id;
  await page.send("Runtime.enable");
  return page;
}

export async function evaluate(page, expression) {
  const response = await page.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (response.exceptionDetails) {
    throw new Error(
      response.exceptionDetails.exception?.description ??
        response.exceptionDetails.text ??
        "Browser evaluation failed.",
    );
  }
  return response.result?.value;
}

export async function waitForText(page, text) {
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

function buttonExpression(name) {
  const label = JSON.stringify(name);
  return `[...document.querySelectorAll("button")].find((button) =>
    button.getAttribute("aria-label") === ${label} ||
    button.textContent.trim() === ${label} ||
    [...button.querySelectorAll("span")].some((span) => span.textContent.trim() === ${label}))`;
}

async function click(page, expression, description) {
  await page.send("Page.bringToFront");
  const point = await waitFor(description, () =>
    evaluate(
      page,
      `(() => {
        const button = ${expression};
        if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") { return; }
        button.scrollIntoView({ block: "center" });
        const { x, y, width, height } = button.getBoundingClientRect();
        if (!width || !height) { return; }
        for (const fraction of [0.5, 0.1, 0.9]) {
          const point = { x: x + width * fraction, y: y + height / 2 };
          if (button.contains(document.elementFromPoint(point.x, point.y))) { return point; }
        }
      })()`,
    ),
  );
  await page.send("Input.dispatchMouseEvent", {
    ...point,
    type: "mousePressed",
    button: "left",
    clickCount: 1,
  });
  await page.send("Input.dispatchMouseEvent", {
    ...point,
    type: "mouseReleased",
    button: "left",
    clickCount: 1,
  });
}

export async function clickButton(page, name) {
  await click(page, buttonExpression(name), `enabled button "${name}"`);
}

export async function clickElement(page, selector) {
  await click(page, `document.querySelector(${JSON.stringify(selector)})`, selector);
}

export async function waitForDisabledButton(page, name) {
  await waitFor(`disabled button "${name}"`, () =>
    evaluate(page, `(${buttonExpression(name)})?.matches(':disabled, [aria-disabled=true]')`),
  );
}

export async function setValue(page, selector, value) {
  await waitFor(`input ${selector} to be available`, () =>
    evaluate(
      page,
      `(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      if (!input || input.disabled) { return false; }
      input.focus();
      input.select();
      return true;
    })()`,
    ),
  );
  if (value === "") {
    await page.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Delete",
      code: "Delete",
      windowsVirtualKeyCode: 46,
    });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Delete", code: "Delete" });
  } else {
    await page.send("Input.insertText", { text: value });
  }
}
