import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { WorktreeInfo } from "./types.js";

/**
 * Get the remote origin URL for a repository
 */
export const getRemoteOriginUrl = (repoRoot: string): string | null => {
  try {
    const output = execFileSync("git", ["remote", "get-url", "origin"], {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    });
    return output.trim() || null;
  } catch {
    return null;
  }
};

/**
 * Normalize a git remote URL to a consistent key format
 * Examples:
 *   git@github.com:user/repo.git → github.com/user/repo
 *   https://github.com/user/repo.git → github.com/user/repo
 *   ssh://git@github.com/user/repo.git → github.com/user/repo
 */
export const normalizeRemoteUrl = (url: string): string => {
  let normalized = url.trim();

  // Remove .git suffix
  if (normalized.endsWith(".git")) {
    normalized = normalized.slice(0, -4);
  }

  // Handle SSH format: git@github.com:user/repo
  const sshMatch = normalized.match(/^git@([^:]+):(.+)$/);
  if (sshMatch) {
    return `${sshMatch[1]}/${sshMatch[2]}`;
  }

  // Handle SSH URL format: ssh://git@github.com/user/repo
  const sshUrlMatch = normalized.match(/^ssh:\/\/git@([^/]+)\/(.+)$/);
  if (sshUrlMatch) {
    return `${sshUrlMatch[1]}/${sshUrlMatch[2]}`;
  }

  // Handle HTTPS format: https://github.com/user/repo
  const httpsMatch = normalized.match(/^https?:\/\/([^/]+)\/(.+)$/);
  if (httpsMatch) {
    return `${httpsMatch[1]}/${httpsMatch[2]}`;
  }

  // Fallback: return as-is (shouldn't happen for valid URLs)
  return normalized;
};

/**
 * Get the normalized repo key for a repository (for config lookup)
 * Returns null if no remote origin is configured
 */
export const getRepoKey = (repoRoot: string): string | null => {
  const remoteUrl = getRemoteOriginUrl(repoRoot);
  if (!remoteUrl) {
    return null;
  }
  return normalizeRemoteUrl(remoteUrl);
};

export const resolveRepoRoot = (cwd: string): string | null => {
  try {
    const output = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    });
    return output.trim() || null;
  } catch {
    return null;
  }
};

export const parseWorktreeList = (output: string): WorktreeInfo[] => {
  const lines = output.split(/\r?\n/);
  const worktrees: WorktreeInfo[] = [];
  let current: Partial<WorktreeInfo> | null = null;

  const pushCurrent = (): void => {
    if (current?.path) {
      worktrees.push({
        path: current.path,
        head: current.head || "",
        branch: current.branch || null,
        isDetached: current.isDetached || false,
        isDirty: false,
        isOnRemote: false,
        lastModified: null,
      });
    }
  };

  for (const line of lines) {
    if (line.startsWith("worktree ")) {
      pushCurrent();
      current = {
        path: line.slice("worktree ".length).trim(),
        head: "",
        branch: null,
        isDetached: false,
      };
      continue;
    }

    if (!current) continue;

    if (line.startsWith("HEAD ")) {
      current.head = line.slice("HEAD ".length).trim();
      continue;
    }

    if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length).trim();
      if (ref.startsWith("refs/heads/")) {
        current.branch = ref.replace("refs/heads/", "");
      }
      continue;
    }

    if (line.trim() === "detached") {
      current.isDetached = true;
      continue;
    }
  }

  pushCurrent();
  return worktrees;
};

export const listWorktrees = (cwd: string): WorktreeInfo[] => {
  const repoRoot = resolveRepoRoot(cwd);
  if (!repoRoot) return [];

  const output = execFileSync("git", ["worktree", "list", "--porcelain"], {
    cwd: repoRoot,
    stdio: ["ignore", "pipe", "ignore"],
    encoding: "utf8",
  });
  const worktrees = parseWorktreeList(output);
  
  // Enrich each worktree with metadata
  return worktrees.map((wt) => enrichWorktreeInfo(repoRoot, wt));
};

export type CreateWorktreeResult =
  | { success: true; path: string }
  | { success: false; error: string };

export const createWorktree = (
  repoRoot: string,
  branchName: string,
  worktreesDir: string,
): CreateWorktreeResult => {
  const worktreePath = `${worktreesDir}/${branchName}`;

  try {
    // Try to create worktree with new branch
    execFileSync("git", ["worktree", "add", "-b", branchName, worktreePath], {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    return { success: true, path: worktreePath };
  } catch {
    // Branch might already exist, try without -b
    try {
      execFileSync("git", ["worktree", "add", worktreePath, branchName], {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
      });
      return { success: true, path: worktreePath };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      return { success: false, error };
    }
  }
};

export type CopyFilesResult =
  | { success: true }
  | { success: false; error: string };

export const copyWorktreeFiles = (
  repoRoot: string,
  worktreePath: string,
  files: string[],
): CopyFilesResult => {
  try {
    for (const file of files) {
      const source = resolve(repoRoot, file);
      const destination = resolve(worktreePath, file);
      const relativeSource = relative(repoRoot, source);
      if (isAbsolute(relativeSource) || relativeSource === ".." || relativeSource.startsWith(`..${sep}`)) {
        return { success: false, error: `Copy path must be inside the repository: ${file}` };
      }
      if (!existsSync(source) || !statSync(source).isFile()) {
        return { success: false, error: `Copy source is not a file: ${file}` };
      }
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(source, destination);
    }
    return { success: true };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }
};

export const getDefaultWorktreesDir = (repoRoot: string): string => {
  // Place worktrees in a sibling 'worktrees' folder
  const parentDir = repoRoot.replace(/\/[^/]+$/, "");
  const repoName = repoRoot.split("/").pop() || "repo";
  return `${parentDir}/${repoName}-worktrees`;
};

/**
 * Check if a worktree has uncommitted changes (dirty state)
 */
export const hasUncommittedChanges = (worktreePath: string): boolean => {
  try {
    const output = execFileSync("git", ["status", "--porcelain"], {
      cwd: worktreePath,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    });
    return output.trim().length > 0;
  } catch {
    // If we can't check, assume it's clean to avoid blocking
    return false;
  }
};

/**
 * Get the last commit date for a worktree
 */
export const getLastCommitDate = (worktreePath: string): Date | null => {
  try {
    const output = execFileSync(
      "git",
      ["log", "-1", "--format=%ci"],
      {
        cwd: worktreePath,
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
      }
    );
    const dateStr = output.trim();
    if (!dateStr) return null;
    return new Date(dateStr);
  } catch {
    return null;
  }
};

/**
 * Check if a branch exists on remote (origin)
 */
export const isBranchOnRemote = (
  repoRoot: string,
  branchName: string
): boolean => {
  try {
    const output = execFileSync(
      "git",
      ["branch", "-r", "--list", `origin/${branchName}`],
      {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
      }
    );
    return output.trim().length > 0;
  } catch {
    return false;
  }
};

/**
 * Enrich worktree info with metadata (dirty status, remote status, last modified)
 */
export const enrichWorktreeInfo = (
  repoRoot: string,
  worktree: WorktreeInfo
): WorktreeInfo => {
  return {
    ...worktree,
    isDirty: hasUncommittedChanges(worktree.path),
    isOnRemote: worktree.branch
      ? isBranchOnRemote(repoRoot, worktree.branch)
      : false,
    lastModified: getLastCommitDate(worktree.path),
  };
};

/**
 * Check if a worktree is the main worktree (the original repo clone)
 */
export const isMainWorktree = (
  repoRoot: string,
  worktreePath: string,
): boolean => {
  // The main worktree path matches the repo root
  return repoRoot === worktreePath;
};

export type UnlinkResult =
  | { success: true }
  | { success: false; error: string };

/**
 * Unlink a worktree - removes the worktree directory but keeps the branch
 */
export const unlinkWorktree = (
  repoRoot: string,
  worktreePath: string,
  force: boolean = false,
): UnlinkResult => {
  try {
    const args = ["worktree", "remove"];
    if (force) {
      args.push("--force");
    }
    args.push(worktreePath);

    execFileSync("git", args, {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    return { success: true };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { success: false, error };
  }
};

export type DeleteResult =
  | { success: true }
  | { success: false; error: string; step: "unlink" | "branch" };

/**
 * Delete a worktree AND its local branch (never touches remote)
 */
export const deleteWorktree = (
  repoRoot: string,
  worktreePath: string,
  branchName: string,
  force: boolean = false,
): DeleteResult => {
  // First unlink the worktree
  const unlinkResult = unlinkWorktree(repoRoot, worktreePath, force);
  if (!unlinkResult.success) {
    return { success: false, error: unlinkResult.error, step: "unlink" };
  }

  // Then delete the local branch (never remote!)
  try {
    execFileSync("git", ["branch", "-D", branchName], {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    return { success: true };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { success: false, error, step: "branch" };
  }
};

export type CreateBranchResult =
  | { success: true }
  | { success: false; error: string };

/**
 * Create a new branch from a specific commit
 */
export const createBranchFromCommit = (
  repoRoot: string,
  branchName: string,
  commitHash: string,
): CreateBranchResult => {
  try {
    execFileSync("git", ["branch", branchName, commitHash], {
      cwd: repoRoot,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    return { success: true };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { success: false, error };
  }
};

export type CheckoutResult =
  | { success: true }
  | { success: false; error: string };

/**
 * Checkout a branch in a specific worktree
 * Note: This changes the branch the worktree is tracking
 */
export const checkoutBranch = (
  worktreePath: string,
  branchName: string,
): CheckoutResult => {
  try {
    execFileSync("git", ["checkout", branchName], {
      cwd: worktreePath,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    return { success: true };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { success: false, error };
  }
};

/**
 * Get the current HEAD commit hash for a worktree
 */
export const getHeadCommit = (worktreePath: string): string | null => {
  try {
    const output = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: worktreePath,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
    });
    return output.trim() || null;
  } catch {
    return null;
  }
};
