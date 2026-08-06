#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getBinaryPath, installBinary as downloadBinary } from "./runtime.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"),
);

const installBinary = async () => {
  const packageRoot = path.join(__dirname, "..");
  const { binaryPath } = getBinaryPath(packageRoot);
  if (fs.existsSync(binaryPath)) return binaryPath;
  return downloadBinary(packageRoot, pkg.version);
};

try {
  if (process.env.CI) {
    console.log("CI detected, skipping binary download.");
    process.exit(0);
  }
  const binaryPath = await installBinary();
  console.log(`opencode-worktree binary installed at: ${binaryPath}`);
} catch (error) {
  console.error("Failed to install opencode-worktree binary.");
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
