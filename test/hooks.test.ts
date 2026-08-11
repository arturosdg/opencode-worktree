import { describe, test, expect, afterAll } from "bun:test";
import { normalizeHookOutput, runPostCreateHook } from "../src/hooks.js";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("normalizeHookOutput", () => {
  test("strips ANSI escape sequences", () => {
    const input = "\u001b[38;2;160;100;90mInstalling\u001b[0m done";
    expect(normalizeHookOutput(input)).toBe("Installing done");
  });

  test("strips OSC hyperlinks", () => {
    const input = "\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007";
    expect(normalizeHookOutput(input)).toBe("link");
  });

  test("handles carriage-return progress overwrite", () => {
    const input = "Scanning files...\rScanning files... 42%\rScanning files... done\n";
    expect(normalizeHookOutput(input)).toBe("Scanning files... done\n");
  });

  test("handles CRLF as line breaks", () => {
    const input = "one\r\ntwo\r\nthree";
    expect(normalizeHookOutput(input)).toBe("one\ntwo\nthree");
  });

  test("preserves unicode", () => {
    const input = "caf\u00e9 \u2014 \u2603 snowman";
    expect(normalizeHookOutput(input)).toBe(input);
  });
});

describe("runPostCreateHook", () => {
  const workdir = mkdtempSync(join(tmpdir(), "opencode-worktree-hook-"));

  afterAll(() => {
    rmSync(workdir, { recursive: true, force: true });
  });

  test("streams output and reports success", async () => {
    const output: string[] = [];
    const result = await new Promise<{ success: boolean; exitCode: number | null }>((resolve) => {
      const abort = runPostCreateHook(workdir, "printf 'hello'", {
        onOutput: (data) => output.push(data),
        onComplete: resolve,
      });
      abort; // no abort expected
    });
    expect(output.join("")).toBe("hello");
    expect(result.success).toBe(true);
    expect(result.exitCode).toBe(0);
  });

  test("reports failure on non-zero exit", async () => {
    const result = await new Promise<{ success: boolean; exitCode: number | null }>((resolve) => {
      runPostCreateHook(workdir, "exit 3", {
        onOutput: () => {},
        onComplete: resolve,
      });
    });
    expect(result.success).toBe(false);
    expect(result.exitCode).toBe(3);
  });

  test("decodes UTF-8 output correctly", async () => {
    const output: string[] = [];
    await new Promise<void>((resolve) => {
      runPostCreateHook(workdir, "printf '\\303\\251\\303\\250'", {
        onOutput: (data) => {
          output.push(data);
        },
        onComplete: () => resolve(),
      });
    });
    expect(output.join("")).toBe("\u00e9\u00e8");
  });

  test("abort suppresses completion", async () => {
    const completed: string[] = [];
    const abort = runPostCreateHook(workdir, "sleep 5", {
      onOutput: () => {},
      onComplete: () => completed.push("done"),
    });
    abort();
    await new Promise((r) => setTimeout(r, 100));
    expect(completed).toEqual([]);
  });

  test("nonexistent cwd reports failure exactly once", async () => {
    const missing = join(workdir, "does-not-exist");
    expect(existsSync(missing)).toBe(false);
    const completions: string[] = [];
    await new Promise<void>((resolve) => {
      runPostCreateHook(missing, "echo hi", {
        onOutput: () => {},
        onComplete: (result) => {
          completions.push(result.success ? "ok" : "fail");
          resolve();
        },
      });
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(completions).toEqual(["fail"]);
  });

  test("streamed ANSI + carriage-return output normalizes to clean tail", async () => {
    const chunks: string[] = [];
    await new Promise<void>((resolve) => {
      runPostCreateHook(
        workdir,
        "printf '\\033[1;36mindexing\\033[0m 0%%\\r\\033[1;36mindexing\\033[0m 50%%\\r\\033[1;36mindexing\\033[0m done\\n'",
        {
          onOutput: (data) => chunks.push(data),
          onComplete: () => resolve(),
        },
      );
    });
    expect(normalizeHookOutput(chunks.join(""))).toBe("indexing done\n");
  });
});
