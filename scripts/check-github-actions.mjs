import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createLinter } from "actionlint";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workflowDir = path.join(rootDir, ".github/workflows");
const files = (await readdir(workflowDir))
  .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
  .sort();
const findings = [];

for (const file of files) {
  const absolutePath = path.join(workflowDir, file);
  const relativePath = path.relative(rootDir, absolutePath);
  const source = await readFile(absolutePath, "utf8");
  const lint = await createLinter();
  for (const finding of lint(source, relativePath)) {
    findings.push(`${relativePath}:${finding.line}:${finding.column}: ${finding.message}`);
  }
}

if (findings.length > 0) {
  console.error(findings.join("\n"));
  process.exit(1);
}

console.log(`Verified ${files.length} GitHub Actions workflows.`);
