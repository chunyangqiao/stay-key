import { execFileSync } from "node:child_process";

export function listWorkspacePackages(rootDir) {
  const pnpmCommand = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const output = execFileSync(pnpmCommand, ["list", "-r", "--depth", "-1", "--json"], {
    cwd: rootDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    shell: process.platform === "win32",
  });
  return JSON.parse(output);
}
