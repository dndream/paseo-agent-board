/// <reference types="node" />
import { join } from "node:path";
import { execCommand } from "@getpaseo/plugin/server";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { accountOrder, accountRule } from "../shared/accounts";
import type { usageRpc } from "../shared/usage";

// The client SDK's providers.listUsage is the legacy provider list: no per-account reports, no
// refresh. The CLI's `usage ls --refresh` is the supported way to make the daemon re-fetch, so the
// daemon-side handler runs it (at most once per 5 minutes) and returns sanitized rows.

const MIN_REFRESH_MS = 5 * 60 * 1000;
const FORCE_REFRESH_MS = 30 * 1000;
const TIMEOUT_MS = 90 * 1000;

type Output = RpcOutput<typeof usageRpc>;
type Row = Output["rows"][number];

interface CliWindow {
  id?: string;
  label?: string;
  shortLabel?: string | null;
  summary?: boolean;
  usedPct?: number | null;
  remainingPct?: number | null;
  resetsAt?: string | null;
  durationSeconds?: number | null;
}
interface CliReport {
  sourceId?: string;
  sourceLabel?: string;
  account?: { label?: string };
  fetchedAt?: string;
  report?: { status?: string; windows?: CliWindow[]; error?: string; problem?: { kind?: string; detail?: string } };
}

function cliPath(): string {
  const local = process.env.LOCALAPPDATA;
  return local ? join(local, "Programs", "Paseo", "resources", "bin", "paseo.cmd") : "paseo";
}

function safeError(text: string | undefined): string | null {
  if (!text) return null;
  return text.includes("@") ? "오류" : text.slice(0, 120);
}

// One row per short label. Two reports that map to the same label are one account seen twice;
// keep the freshest. Unmapped reports are numbered, never named.
export function toRows(reports: readonly CliReport[]): Row[] {
  const byShort = new Map<string, Row>();
  let unmapped = 0;
  for (const r of reports) {
    const source = r.sourceId ?? "";
    const rule = accountRule(source, r.account?.label ?? r.sourceLabel ?? "");
    if (rule?.hide) continue;
    const short = rule?.short ?? `계정${++unmapped}`;
    const rep = r.report ?? {};
    const row: Row = {
      short,
      source: rule?.source ?? source,
      order: accountOrder(short),
      available: rep.status === "available",
      error: safeError(rep.error ?? rep.problem?.detail ?? rep.problem?.kind),
      fetchedAt: r.fetchedAt ?? null,
      windows: (rep.windows ?? []).map((w) => ({
        id: String(w.id ?? ""),
        label: String(w.label ?? ""),
        shortLabel: w.shortLabel ?? null,
        summary: w.summary,
        usedPct: w.usedPct ?? null,
        remainingPct: w.remainingPct ?? null,
        resetsAt: w.resetsAt ?? null,
        durationSeconds: w.durationSeconds ?? null,
      })),
    };
    const prev = byShort.get(short);
    if (!prev || Date.parse(row.fetchedAt ?? "") > Date.parse(prev.fetchedAt ?? "")) byShort.set(short, row);
  }
  return [...byShort.values()].sort((a, b) => a.order - b.order);
}

let cache: Output = { rows: [], refreshedAt: null };
let lastRefresh = 0;
let inflight: Promise<Output> | null = null;

async function run(refresh: boolean): Promise<Output> {
  const args = ["usage", "ls", "--json", ...(refresh ? ["--refresh"] : [])];
  const { stdout } = await execCommand(cliPath(), args, { timeout: TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  const rows = toRows(JSON.parse(stdout) as CliReport[]);
  if (refresh || lastRefresh === 0) lastRefresh = Date.now();
  return { rows, refreshedAt: lastRefresh };
}

export async function readUsage({ refresh, force }: RpcInput<typeof usageRpc>): Promise<Output> {
  const floor = force ? FORCE_REFRESH_MS : MIN_REFRESH_MS;
  const due = (refresh || !!force) && Date.now() - lastRefresh >= floor;
  if (inflight) return inflight;
  inflight = run(due)
    .then((out) => (cache = out))
    .catch((e) => {
      console.error("usage refresh failed:", e instanceof Error ? e.message : String(e));
      if (cache.rows.length) return cache;
      throw e;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
