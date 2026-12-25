import assert from "node:assert/strict";
import { constants } from "node:fs";
import { access, cp, mkdir, readdir, readFile, stat, symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { SYNC_SERVICE_HOST, SYNC_SERVICE_PORT } from "@stay-key/protocol/constants";

import {
  CdpConnection,
  clickButton,
  clickElement,
  connectPage,
  evaluate,
  launchBrowser,
  launchChrome,
  loadExtension,
  openSidePanel,
  setValue,
  waitFor,
  waitForDisabledButton,
  waitForText,
} from "./browser.mjs";
import { checkClipboard, checkEntryFiles, unlockKeyring } from "./native.mjs";

const requireFromExtension = createRequire(
  new URL("../../apps/extension/package.json", import.meta.url),
);
const fixtureUrl = pathToFileURL(
  requireFromExtension.resolve("@stay-key/core/tests/v1-vault.fixture"),
).href;
const { legacyVaultV1 } = await import(fixtureUrl);

const directory = process.argv[2];
assert(
  process.platform === "linux" &&
    directory &&
    process.env.HOME === path.join(directory, "home") &&
    process.env.DISPLAY &&
    process.env.XAUTHORITY &&
    process.env.DBUS_SESSION_BUS_ADDRESS,
  "Run pnpm test:clients:smoke to create an isolated desktop session.",
);

const output = fileURLToPath(
  new URL(`../../apps/desktop/out/Stay Key (Unsigned)-linux-${process.arch}/`, import.meta.url),
);
const desktopDir = path.join(directory, "packaged-desktop");
const executable = path.join(desktopDir, "stay-key");
const extensionPath = fileURLToPath(new URL("../../apps/extension/dist", import.meta.url));
const PIN = "193725";
const RECOVERY_ANSWER = "synthetic recovery answer";
const LOCKED = "保险库已锁定";
const SEARCH = "input[type=search]";
const LEGACY_PIN = "246810";
const LEGACY_HOST = "example.com";

function entry(label) {
  return {
    host: `${label}.example.test`,
    username: `${label}-test-account`,
    password: `${label}-test-password`,
    tags: [],
  };
}

async function requireFreeSyncPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(SYNC_SERVICE_PORT, SYNC_SERVICE_HOST, resolve);
  });
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

async function prepareDesktop() {
  const sandbox = process.env.CHROME_DEVEL_SANDBOX ?? "/opt/google/chrome/chrome-sandbox";
  const helper = await stat(sandbox);
  assert(
    helper.isFile() && helper.uid === 0 && (helper.mode & 0o4000) !== 0,
    "Install the trusted Chrome sandbox helper or set CHROME_DEVEL_SANDBOX to its path.",
  );
  // Keep the renderer sandbox on without changing permissions on a build artifact.
  await cp(output, desktopDir, {
    recursive: true,
    filter: (source) => path.basename(source) !== "chrome-sandbox",
    mode: constants.COPYFILE_FICLONE,
  });
  await symlink(path.resolve(sandbox), path.join(desktopDir, "chrome-sandbox"));
}

async function startDesktop(profile) {
  const desktop = await launchBrowser(executable, [
    `--user-data-dir=${profile}`,
    "--password-store=gnome-libsecret",
  ]);
  try {
    const page = await connectPage(
      desktop.port,
      (target) => target.url.startsWith("file:") && target.url.endsWith("/index.html"),
    );
    return { ...desktop, page };
  } catch (error) {
    await desktop.stop();
    throw new Error(`${error.message}\n${desktop.getStderr()}`, { cause: error });
  }
}

async function seedLegacyVault(page, browser, id) {
  const getWorker = async () => {
    const { targetInfos } = await browser.send("Target.getTargets");
    return targetInfos.find(
      ({ type, url }) => type === "service_worker" && url.startsWith(`chrome-extension://${id}/`),
    );
  };
  const previous = await waitFor("the legacy Extension worker", getWorker);
  await evaluate(
    page,
    `chrome.storage.local.set({ "stay-key.vault": ${JSON.stringify(legacyVaultV1)} })`,
  );
  await page.send("ServiceWorker.enable");
  await page.send("ServiceWorker.stopAllWorkers");
  await browser.send("Target.closeTarget", { targetId: page.targetId });
  page.close();
  await waitFor("the original Extension worker to exit after seeding", async () => {
    const worker = await getWorker();
    return worker?.targetId !== previous.targetId;
  });
}

async function enterPin(page, selector, pin) {
  for (const [index, digit] of [...pin].entries()) {
    await setValue(page, index === 0 ? selector : `${selector}-${index}`, digit);
  }
}

async function createVault(page) {
  await clickButton(page, "开始设置");
  await enterPin(page, "#setup-pin", PIN);
  await clickButton(page, "下一步");
  await setValue(page, "#recovery-question", "Synthetic smoke question?");
  await setValue(page, "#recovery-answer", RECOVERY_ANSWER);
  await clickElement(page, "[role=checkbox]");
  await clickButton(page, "完成设置");
  await waitForText(page, "保险库为空");
}

async function unlock(page, pin, openScreen = "保存密码") {
  await waitForText(page, LOCKED);
  await enterPin(page, "#unlock-pin", pin);
  await waitForText(page, openScreen);
}

async function recover(page, pin) {
  await clickButton(page, "忘记 PIN 码？");
  await setValue(page, "#recovery-unlock-answer", RECOVERY_ANSWER);
  await clickButton(page, "验证并继续");
  await enterPin(page, "#reset-pin", pin);
  await clickButton(page, "保存并继续");
  await waitForText(page, "保存密码");
}

async function pairingSettings(page) {
  await clickButton(page, "设置");
  await clickButton(page, "已连接的设备");
}

async function backToSettings(page) {
  await clickButton(page, "返回");
  await waitFor("settings heading", () =>
    evaluate(page, `document.querySelector("h1")?.innerText === "设置"`),
  );
}

async function pair(desktop, extension) {
  await pairingSettings(desktop);
  await clickButton(desktop, "生成配对码");
  const code = await waitFor("Desktop to issue a pairing code", () =>
    evaluate(
      desktop,
      `document.querySelector('[aria-label="配对码"]')?.innerText.match(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/)?.[0]`,
    ),
  );
  await setValue(extension, "#desktop-pairing-code", code);
  await clickButton(extension, "连接 Desktop");
}

async function addEntry(page, { host, username, password }) {
  await clickButton(page, "保存密码");
  await setValue(page, "#entry-host", host);
  await setValue(page, "#entry-username", username);
  await setValue(page, "#entry-password", password);
  await clickButton(page, "保存");
  await waitForText(page, host);
}

async function checkCrud(writer, reader, label) {
  const original = entry(label);
  const updated = entry(`${label}-edited`);
  await addEntry(writer, original);
  await waitForText(reader, original.host);
  await setValue(reader, SEARCH, "no-matching-smoke-site");
  await waitForText(reader, "没有匹配的条目");
  await setValue(reader, SEARCH, original.host);
  await waitForText(reader, original.host);
  await setValue(reader, SEARCH, "");

  await clickButton(writer, original.host);
  await clickButton(writer, "编辑");
  await setValue(writer, "#entry-host", updated.host);
  await clickButton(writer, "保存");
  const edited = await waitForText(reader, updated.host);
  assert(!edited.includes(original.host), "Editing left a duplicate at the old site.");
  await clickButton(writer, updated.host);
  await clickButton(writer, "编辑");
  await clickButton(writer, "删除");
  await waitForText(reader, "保险库为空");
  await waitForText(writer, "保险库为空");
}

async function useClients(name, run, { legacy = false } = {}) {
  const profile = path.join(directory, `desktop-${name}`);
  await mkdir(profile);
  const state = {};
  try {
    await requireFreeSyncPort();
    state.desktop = await startDesktop(profile);
    state.chrome = await launchChrome({ profileDir: path.join(directory, `chrome-${name}`) });
    state.browser = await CdpConnection.connect(state.chrome.version.webSocketDebuggerUrl);
    const id = await loadExtension(state.browser, extensionPath);
    state.extensionId = id;
    if (legacy) {
      const seedPage = await openSidePanel(state.browser, id, state.chrome.port);
      await seedLegacyVault(seedPage, state.browser, id);
    }
    state.extension = await openSidePanel(state.browser, id, state.chrome.port);
    if (!legacy) {
      console.log(`Clients: ${state.desktop.version.Browser} / ${state.chrome.version.Browser}`);
    }
    await run(state, profile);
  } catch (error) {
    for (const [client, page, stderr] of [
      ["Desktop", state.desktop?.page, state.desktop?.getStderr()],
      ["Chrome", state.extension, state.chrome?.getStderr()],
    ]) {
      const screen = page
        ? await evaluate(page, "document.body.innerText").catch(() => undefined)
        : undefined;
      console.error(`${client} screen:\n${screen ?? "not available"}\n${stderr ?? ""}`);
    }
    throw error;
  } finally {
    state.extension?.close();
    state.browser?.close();
    state.desktop?.page.close();
    await Promise.all([state.chrome?.stop(), state.desktop?.stop()]);
  }
}

async function checkFreshWorkflow(state, profile) {
  let { page: desktop } = state.desktop;
  let { extension } = state;
  await createVault(desktop);
  await waitForText(extension, "连接 Desktop");
  await pair(desktop, extension);
  await waitForText(extension, LOCKED);
  await unlock(extension, PIN);
  await backToSettings(desktop);
  await clickButton(desktop, "返回");
  console.log("PASS Create a vault, pair over real loopback and unlock Chrome independently.");

  await checkCrud(desktop, extension, "created-on-desktop");
  await checkCrud(extension, desktop, "created-in-chrome");
  console.log("PASS Create, search, edit and delete from both clients with bidirectional sync.");

  const retained = entry("retained");
  await addEntry(desktop, retained);
  await waitForText(extension, retained.host);
  await clickButton(desktop, "锁定");
  await waitForText(desktop, LOCKED);
  await waitForText(extension, retained.host);
  await recover(desktop, "759131");
  await waitForText(extension, LOCKED);
  await unlock(extension, "759131");
  await clickButton(extension, "锁定");
  await waitForText(extension, LOCKED);
  await waitForText(desktop, retained.host);
  await recover(extension, "602419");
  await waitForText(desktop, LOCKED);
  await enterPin(desktop, "#unlock-pin", "759131");
  await waitForText(desktop, "PIN 码错误");
  await unlock(desktop, "602419");
  await waitForText(desktop, retained.host);
  await waitForText(extension, retained.host);
  console.log(
    "PASS Independent locks and recovery in each client invalidate the other session without data loss.",
  );

  desktop.close();
  await state.desktop.stop();
  await waitForText(extension, "Desktop 离线 · 只读");
  await clickButton(extension, "锁定");
  await unlock(extension, "602419");
  await waitForText(extension, retained.host);
  await waitForDisabledButton(extension, "保存密码");
  await clickButton(extension, retained.host);
  await waitForDisabledButton(extension, "编辑");
  await clickButton(extension, "设置");
  await waitForDisabledButton(extension, "导入条目");
  await clickButton(extension, "复制后清除剪贴板");
  await waitForDisabledButton(extension, "15秒");
  await backToSettings(extension);
  await clickButton(extension, "返回");
  await requireFreeSyncPort();
  state.desktop = await startDesktop(profile);
  desktop = state.desktop.page;
  await unlock(desktop, "602419");
  await waitForText(extension, "已连接 Desktop");
  const resynced = entry("after-reconnect");
  await addEntry(extension, resynced);
  await waitForText(desktop, resynced.host);
  console.log(
    "PASS Chrome unlocks cached data read-only offline, then resumes syncing after Desktop restarts.",
  );

  await clickButton(desktop, "设置");
  await clickButton(desktop, "复制后清除剪贴板");
  await clickButton(desktop, "15秒");
  await backToSettings(desktop);
  await clickButton(desktop, "返回");
  await clickButton(extension, "设置");
  await clickButton(extension, "复制后清除剪贴板");
  await waitFor("Chrome to receive the clipboard delay", () =>
    evaluate(
      extension,
      `[...document.querySelectorAll('[role="radio"][aria-checked="true"]')].some((node) => node.innerText.trim() === "15秒")`,
    ),
  );
  await backToSettings(extension);
  await clickButton(extension, "返回");
  for (const [name, page] of [
    ["Desktop", desktop],
    ["Chrome", extension],
  ]) {
    console.log(`Checking ${name} native clipboard...`);
    if (name === "Chrome") {
      extension = await checkClipboard(page, retained, async () => {
        const result = await state.browser.send("Target.closeTarget", { targetId: page.targetId });
        assert(result.success, "Chrome did not close the extension page.");
        page.close();
        return async () => {
          state.extension = await openSidePanel(
            state.browser,
            state.extensionId,
            state.chrome.port,
          );
          return state.extension;
        };
      });
    } else {
      await checkClipboard(page, retained);
    }
    console.log(
      `PASS ${name} copied real account and password bytes, cleared them, and kept a replacement.`,
    );
  }

  for (const [name, page, peer, titles] of [
    ["Desktop", desktop, extension, { open: "^导入条目$", save: "^导出条目$" }],
    [
      "Chrome",
      extension,
      desktop,
      {
        open: "^(Open( File)?|Select a file this site can read)$",
        save: "^(Save( As)?|Warning: this site can see edits you make)$",
      },
    ],
  ]) {
    console.log(`Checking ${name} native file dialogs...`);
    const imported = entry(`imported-by-${name.toLowerCase()}`);
    await checkEntryFiles(page, titles, process.env.HOME, retained, imported);
    await waitForText(peer, imported.host);
    console.log(
      `PASS ${name} native Save/Open/Cancel, export contents and import with duplicate skipping.`,
    );
  }

  await pairingSettings(desktop);
  await clickButton(desktop, "撤销配对");
  await clickButton(desktop, "确认撤销");
  await waitFor("Chrome to return to the pairing form", () =>
    evaluate(extension, `document.querySelector("#desktop-pairing-code") !== null`),
  );
  const exposedCache = await evaluate(
    extension,
    `document.body.innerText.includes(${JSON.stringify(retained.host)})`,
  );
  assert(!exposedCache, "Chrome exposed cached entries after revocation.");
  console.log("PASS Desktop revocation returns Chrome to pairing without the old cache.");
}

async function checkMigration({ desktop: { page: desktop }, extension }, profile, adopt) {
  const desktopEntry = entry("original-desktop");
  await createVault(desktop);
  await addEntry(desktop, desktopEntry);
  await unlock(extension, LEGACY_PIN);
  await waitForText(extension, LEGACY_HOST);
  await clickButton(extension, "设置");
  await clickButton(extension, "迁移到 Desktop");
  await waitForText(extension, "迁移现有保险库");
  await pair(desktop, extension);
  await waitForText(extension, "等待 Desktop 确认");
  await waitForText(desktop, "请选择最初的权威来源");
  const originalDesktopVault = await readFile(path.join(profile, "vault.json"));
  await clickButton(desktop, adopt ? "使用扩展保险库" : "保留 Desktop 保险库");

  if (!adopt) {
    await backToSettings(desktop);
    await clickButton(desktop, "返回");
  } else {
    await unlock(desktop, LEGACY_PIN, "已连接的设备");
    await backToSettings(desktop);
    await clickButton(desktop, "返回");
  }
  const route = await waitFor("Chrome migration to complete", async () => {
    const body = await evaluate(extension, "document.body.innerText");
    if (body?.includes(LOCKED)) {
      return "locked";
    }
    if (body?.includes("迁移已完成")) {
      return "completed";
    }
  });
  if (route === "locked") {
    await unlock(extension, adopt ? LEGACY_PIN : PIN);
  } else {
    await backToSettings(extension);
    await clickButton(extension, "返回");
  }
  const [expected, rejected] = adopt
    ? [LEGACY_HOST, desktopEntry.host]
    : [desktopEntry.host, LEGACY_HOST];
  for (const page of [desktop, extension]) {
    const content = await waitForText(page, expected);
    assert(!content.includes(rejected), "Migration silently merged the unused vault.");
  }
  if (adopt) {
    const backups = (await readdir(profile)).filter((name) =>
      name.startsWith("vault.before-migration-"),
    );
    assert.equal(backups.length, 1, "Expected one encrypted Desktop rollback copy.");
    const saved = await readFile(path.join(profile, backups[0]));
    assert.deepEqual(JSON.parse(saved), JSON.parse(originalDesktopVault));
  } else {
    const saved = await evaluate(
      extension,
      `chrome.storage.local.get("stay-key.vault-before-migration")`,
    );
    assert.deepEqual(saved["stay-key.vault-before-migration"], legacyVaultV1);
  }
  console.log(
    `PASS Nonempty v1 migration: ${adopt ? "adopt Extension" : "keep Desktop"} without merging; unselected encrypted vault retained.`,
  );
}

await Promise.all([
  access(path.join(output, "stay-key")),
  access(path.join(output, "resources", "app.asar")),
  access(path.join(extensionPath, "manifest.json")),
]);
await prepareDesktop();
unlockKeyring();
await useClients("fresh", checkFreshWorkflow);
await useClients("adopt", (state, profile) => checkMigration(state, profile, true), {
  legacy: true,
});
await useClients("keep", (state, profile) => checkMigration(state, profile, false), {
  legacy: true,
});
