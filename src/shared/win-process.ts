/**
 * Windows process lookups for profile lock recovery.
 *
 * Posix reads /proc or `ps` and Chrome's SingletonLock symlink. Windows has
 * neither: the profile only holds a `lockfile` (no pid inside), so the owner is
 * found by asking WMI for the Chrome browser process (no `--type=`) whose
 * command line names the profile dir. One PowerShell call costs ~0.5 s; it only
 * runs on the slow recovery path, never on a normal launch.
 */
import { execFileSync } from "node:child_process";

export interface WinProcess {
  pid: number;
  ppid: number;
  /** Command line with backslashes turned into "/" (paths in this codebase use "/"). */
  cmd: string;
}

function query(filter: string): WinProcess[] {
  const script =
    `$ErrorActionPreference='SilentlyContinue';` +
    `@(Get-CimInstance Win32_Process -Filter "${filter}" | ` +
    `ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; cmd = [string]$_.CommandLine } }) | ` +
    `ConvertTo-Json -Compress`;
  try {
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
      timeout: 15_000,
    }).trim();
    if (!out) return [];
    const parsed = JSON.parse(out) as WinProcess | WinProcess[];
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.map((p) => ({ pid: Number(p.pid), ppid: Number(p.ppid), cmd: (p.cmd ?? "").replace(/\\/g, "/") }));
  } catch {
    return [];
  }
}

export function winProcess(pid: number): WinProcess | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return query(`ProcessId=${pid}`)[0] ?? null;
}

/** Pid of the Chrome/Edge browser process that uses `profileDir` as its user-data-dir, or null. */
export function winBrowserPidForProfile(profileDir: string): number | null {
  const needle = profileDir.replace(/\\/g, "/").toLowerCase();
  const procs = query(`Name='chrome.exe' OR Name='msedge.exe' OR Name='chromium.exe'`);
  for (const p of procs) {
    const cmd = p.cmd.toLowerCase();
    if (cmd.includes("--type=")) continue; // renderer/gpu/utility children
    if (cmd.includes(needle)) return p.pid;
  }
  return null;
}
