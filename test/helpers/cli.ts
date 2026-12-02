/**
 * Run the dev-browser CLI (dev mode) against an isolated DEV_BROWSER_HOME.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * The daemon endpoint for a home dir: `<home>/daemon.sock` on posix, a named
 * pipe on Windows (see paths.socket()).
 */
export function daemonEndpoint(home: string): string {
  const prev = process.env.DEV_BROWSER_HOME;
  const prevSock = process.env.DEV_BROWSER_SOCKET;
  process.env.DEV_BROWSER_HOME = home;
  delete process.env.DEV_BROWSER_SOCKET;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (require("../../src/shared/paths.ts") as typeof import("../../src/shared/paths.ts")).paths.socket();
  } finally {
    if (prev === undefined) delete process.env.DEV_BROWSER_HOME;
    else process.env.DEV_BROWSER_HOME = prev;
    if (prevSock !== undefined) process.env.DEV_BROWSER_SOCKET = prevSock;
  }
}

/** rm -rf that retries while Windows still holds files (an exiting daemon or Chrome), up to ~10 s. */
export async function rmRetry(dir: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (i >= 100 || (code !== "EBUSY" && code !== "EPERM")) throw err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CliEnv {
  home: string;
  run(args: string[], opts?: { stdin?: string; timeoutMs?: number; env?: Record<string, string>; cwd?: string }): Promise<CliResult>;
  /** Stop the daemon and delete the home dir. */
  cleanup(): Promise<void>;
}

const ROOT = path.resolve(import.meta.dir, "../..");
const MAIN = path.join(ROOT, "src/cli/main.ts");

export function makeCliEnv(prefix = "dev-browser-test-"): CliEnv {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const baseEnv: Record<string, string> = { ...(process.env as Record<string, string>), DEV_BROWSER_HOME: home };
  delete baseEnv.NODE_PATH;
  const run = async (
    args: string[],
    opts: { stdin?: string; timeoutMs?: number; env?: Record<string, string>; cwd?: string } = {},
  ): Promise<CliResult> => {
    const proc = Bun.spawn([process.execPath, MAIN, ...args], {
      cwd: opts.cwd ?? ROOT,
      env: { ...baseEnv, ...(opts.env ?? {}) },
      stdin: opts.stdin !== undefined ? new TextEncoder().encode(opts.stdin) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const timeoutMs = opts.timeoutMs ?? 60_000;
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    return { code, stdout, stderr };
  };
  return {
    home,
    run,
    cleanup: async () => {
      try {
        await run(["stop"], { timeoutMs: 15_000 });
      } catch {
        /* ignore */
      }
      await new Promise((r) => setTimeout(r, 200));
      await rmRetry(home);
    },
  };
}
