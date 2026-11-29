const [major, minor] = process.versions.node.split(".").map(Number);

if (major < 22 || (major === 22 && minor < 13)) {
  console.error(
    `Stay Key requires Node.js >=22.13.0; current version is ${process.versions.node}. Run \`nvm use\` to switch to the version in .nvmrc.`,
  );
  process.exit(1);
}
