import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

export type HookResult = {
  success: boolean;
  exitCode: number | null;
};

export type HookCallbacks = {
  onOutput: (data: string) => void;
  onComplete: (result: HookResult) => void;
};

/**
 * Normalize raw hook output for display in the TUI:
 * strips ANSI/VT escape sequences and applies carriage-return
 * (progress bar) overwrite semantics.
 */
export const normalizeHookOutput = (raw: string): string => {
  const stripped = stripVTControlCharacters(raw);
  let out = "";
  let line = "";
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (ch === "\r") {
      if (stripped[i + 1] === "\n") {
        out += line + "\n";
        line = "";
        i++;
      } else {
        line = "";
      }
    } else if (ch === "\n") {
      out += line + "\n";
      line = "";
    } else {
      line += ch;
    }
  }
  return out + line;
};

/**
 * Run a post-create hook command with streaming output
 * Returns a function to abort the hook if needed
 */
export const runPostCreateHook = (
  worktreePath: string,
  command: string,
  callbacks: HookCallbacks
): (() => void) => {
  const isWin = process.platform === "win32";
  const shell = isWin ? "cmd" : "/bin/sh";
  const shellFlag = isWin ? "/c" : "-c";

  // detached starts a new process group so abort can kill the whole tree
  const child = spawn(shell, [shellFlag, command], {
    cwd: worktreePath,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env },
    detached: !isWin,
  });

  // Decode streams as UTF-8 so multibyte characters are not split across chunks
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");

  let settled = false;
  let aborted = false;

  const settle = (result: HookResult): void => {
    if (settled) return;
    settled = true;
    if (aborted) return; // caller already handled the abort
    callbacks.onComplete(result);
  };

  child.stdout?.on("data", (data: string) => {
    if (aborted) return;
    callbacks.onOutput(data);
  });

  child.stderr?.on("data", (data: string) => {
    if (aborted) return;
    callbacks.onOutput(data);
  });

  child.on("error", (err: Error) => {
    if (aborted) return;
    callbacks.onOutput(`Error: ${err.message}\n`);
    settle({ success: false, exitCode: null });
  });

  child.on("close", (code: number | null) => {
    settle({ success: code === 0, exitCode: code });
  });

  // Abort: terminate the whole process group
  return () => {
    if (settled) return;
    aborted = true;
    const pid = child.pid;
    if (pid === undefined) return;

    if (isWin) {
      spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
        stdio: "ignore",
      });
    } else {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
      setTimeout(() => {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // already gone
        }
      }, 2000);
    }
  };
};
