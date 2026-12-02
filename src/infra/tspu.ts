import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TspuConfig } from "../config";

/**
 * Client for krugvpn-bot's ops/tspu-watch/tspu_watch.py --bot, reached over
 * SSH. The host's authorized_keys pins this key to that script, so the
 * command sent here is only read from $SSH_ORIGINAL_COMMAND, never run.
 */

export interface TspuCheck {
  /** ok | partial | sni (SNI cut, IP passes) | entry (SNI and IP cut) | nodes (no RU vantage worked). */
  verdict: "ok" | "partial" | "sni" | "entry" | "nodes";
  /** Entry IP that ru-1 resolves to now. */
  ip: string;
  standby: string | null;
  /** The standby's IP passes from at least one RU node. */
  standby_ok: boolean;
  /** Moving to the standby can help: entry/partial verdict and a standby that passes. */
  can_failover: boolean;
  /** Telegram HTML, the same report tspu-watch posts from cron. */
  report: string;
}

/** One round of check-host requests takes about 1.5 s per request plus 20 s. */
const CHECK_TIMEOUT_MS = 6 * 60_000;
/** The failover itself runs detached on the host; this only starts it. */
const FAILOVER_START_TIMEOUT_MS = 60_000;

export const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

let sshFiles: { key: string; knownHosts: string } | null = null;

function files(t: TspuConfig): { key: string; knownHosts: string } {
  if (!sshFiles) {
    const dir = mkdtempSync(join(tmpdir(), "tspu-ssh-"));
    const key = join(dir, "id");
    let pem = Buffer.from(t.SSH_KEY_B64, "base64").toString("utf8");
    // OpenSSH rejects a private key without the final newline.
    if (!pem.endsWith("\n")) {
      pem += "\n";
    }
    writeFileSync(key, pem, { mode: 0o600 });
    const knownHosts = join(dir, "known_hosts");
    writeFileSync(knownHosts, `${t.SSH_KNOWN_HOSTS.trim()}\n`, { mode: 0o600 });
    sshFiles = { key, knownHosts };
  }
  return sshFiles;
}

/** Runs one bot command on the host; resolves its JSON line, rejects on its "error". */
function remote(
  t: TspuConfig,
  command: string,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const { key, knownHosts } = files(t);
  const args = [
    "-F", "/dev/null",
    "-i", key,
    "-p", String(t.SSH_PORT),
    "-o", "BatchMode=yes",
    "-o", "IdentitiesOnly=yes",
    "-o", "StrictHostKeyChecking=yes",
    "-o", `UserKnownHostsFile=${knownHosts}`,
    "-o", "ConnectTimeout=15",
    "-o", "ServerAliveInterval=30",
    "-o", "LogLevel=ERROR",
    `${t.SSH_USER}@${t.SSH_HOST}`,
    command,
  ];
  return new Promise((resolve, reject) => {
    execFile(
      "ssh",
      args,
      { timeout: timeoutMs, maxBuffer: 1 << 20 },
      (err, stdout, stderr) => {
        const last = stdout.trim().split("\n").pop() ?? "";
        let out: unknown = null;
        try {
          out = JSON.parse(last);
        } catch {
          /* handled below */
        }
        if (out !== null && typeof out === "object") {
          const obj = out as Record<string, unknown>;
          if (typeof obj.error === "string") {
            reject(new Error(obj.error));
          } else {
            resolve(obj);
          }
          return;
        }
        const why = err ? err.message.split("\n")[0] : "no JSON in output";
        reject(new Error(`ssh ${command}: ${why}; ${stderr.trim().slice(-300)}`));
      },
    );
  });
}

/** One TSPU check round from Russian vantage points (takes minutes). */
export async function runTspuCheck(t: TspuConfig): Promise<TspuCheck> {
  const out = await remote(t, "check", CHECK_TIMEOUT_MS);
  if (typeof out.verdict !== "string" || typeof out.report !== "string") {
    throw new Error(`unexpected check output: ${JSON.stringify(out).slice(0, 200)}`);
  }
  return out as unknown as TspuCheck;
}

/**
 * Starts failover.sh to the standby on the host. Returns once it is started;
 * tspu-watch posts the result to the infra topic itself.
 */
export async function startFailover(t: TspuConfig, ip: string): Promise<void> {
  if (!IPV4.test(ip)) {
    throw new Error(`not an IPv4 address: ${ip}`);
  }
  const out = await remote(t, `failover ${ip}`, FAILOVER_START_TIMEOUT_MS);
  if (out.started !== true) {
    throw new Error(`unexpected failover output: ${JSON.stringify(out).slice(0, 200)}`);
  }
}
