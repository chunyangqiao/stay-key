import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "linux" || process.getuid() === 0) {
  throw new Error(
    "Run the dual-client smoke as a non-root user in a disposable Linux VM or runner.",
  );
}

const directory = await mkdtemp(path.join(tmpdir(), "stay-key-clients-"));
try {
  const home = path.join(directory, "home");
  const runtime = path.join(directory, "runtime");
  await Promise.all([mkdir(home), mkdir(runtime, { mode: 0o700 })]);
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    XDG_RUNTIME_DIR: runtime,
    XDG_SESSION_TYPE: "x11",
    GDK_BACKEND: "x11",
    GTK_USE_PORTAL: "0",
    LC_ALL: "C.UTF-8",
  };
  for (const key of [
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
    "DBUS_SESSION_BUS_ADDRESS",
    "DBUS_STARTER_ADDRESS",
    "DBUS_STARTER_BUS_TYPE",
    "GNOME_KEYRING_CONTROL",
  ]) {
    delete env[key];
  }
  const child = spawn(
    "xvfb-run",
    [
      "-a",
      "-s",
      "-screen 0 1440x900x24 -nolisten tcp",
      "dbus-run-session",
      "--",
      process.execPath,
      "--experimental-strip-types",
      fileURLToPath(new URL("./smoke/dual-client.mjs", import.meta.url)),
      directory,
    ],
    { env, stdio: "inherit" },
  );
  const [exitCode, signal] = await once(child, "exit");
  if (signal !== null) {
    throw new Error(`Isolated smoke session terminated by ${signal}.`);
  }
  process.exitCode = exitCode;
} finally {
  await rm(directory, { recursive: true, force: true });
}
