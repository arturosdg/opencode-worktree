import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const detectPlatformAndArch = () => ({
  platform: { darwin: "darwin", linux: "linux", win32: "windows" }[os.platform()] ?? os.platform(),
  arch: { x64: "x64", arm64: "arm64" }[os.arch()] ?? os.arch(),
});

export const getBinaryPath = (packageRoot) => {
  const { platform } = detectPlatformAndArch();
  const binaryName = platform === "windows" ? "opencode-worktree.exe" : "opencode-worktree-bin";
  return { binaryPath: path.join(packageRoot, "bin", binaryName), binaryName };
};

export const installBinary = async (packageRoot, version) => {
  const { platform, arch } = detectPlatformAndArch();
  const isWindows = platform === "windows";
  const downloadName = `opencode-worktree-${platform}-${arch}${isWindows ? ".exe" : ""}`;
  const downloadUrl = `https://github.com/arturosdg/opencode-worktree/releases/download/v${version}/${downloadName}`;
  const { binaryPath } = getBinaryPath(packageRoot);
  const response = await fetch(downloadUrl);
  if (!response.ok) throw new Error(`Failed to download ${downloadUrl} (${response.status})`);
  fs.mkdirSync(path.dirname(binaryPath), { recursive: true });
  fs.writeFileSync(binaryPath, Buffer.from(await response.arrayBuffer()));
  if (!isWindows) fs.chmodSync(binaryPath, 0o755);
  return binaryPath;
};
