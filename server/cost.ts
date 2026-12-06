/// <reference types="node" />
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { costRpc } from "../shared/cost";

// Reads tokens from what Paseo and the providers already keep on disk; never writes anything.
// Claude: the agent record's sessionMetrics ("57.2K ↑ · 634.6K ↓").
// Codex: the last token_count event of the session's rollout log (input minus cached, plus output).

const HOME = homedir();
const AGENTS_DIR = join(HOME, ".paseo", "agents");
const CODEX_DIR = join(HOME, ".codex", "sessions");
const ID_RE = /^[0-9a-f-]{8,64}$/i;
const TAIL_BYTES = 512 * 1024;
const RESCAN_MS = 60_000;

type Item = RpcOutput<typeof costRpc>["items"][string];
interface AgentRecord {
  provider?: string;
  createdAt?: string;
  lastActivityAt?: string;
  sessionMetrics?: { label?: string; value?: string }[] | null;
  persistence?: { sessionId?: string } | null;
}

const recordPaths = new Map<string, string>();
let recordScan = 0;
function findRecord(id: string): string | null {
  const known = recordPaths.get(id);
  if (known && existsSync(known)) return known;
  if (Date.now() - recordScan < RESCAN_MS && recordScan > 0) return null;
  recordScan = Date.now();
  try {
    for (const dir of readdirSync(AGENTS_DIR)) {
      let files: string[];
      try {
        files = readdirSync(join(AGENTS_DIR, dir));
      } catch {
        continue;
      }
      for (const f of files) if (f.endsWith(".json")) recordPaths.set(f.slice(0, -5), join(AGENTS_DIR, dir, f));
    }
  } catch {
    return null;
  }
  return recordPaths.get(id) ?? null;
}

const rollouts = new Map<string, string>();
let rolloutScan = 0;
function findRollout(sessionId: string): string | null {
  const known = rollouts.get(sessionId);
  if (known && existsSync(known)) return known;
  if (Date.now() - rolloutScan < RESCAN_MS && rolloutScan > 0) return null;
  rolloutScan = Date.now();
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (depth < 3) walk(join(dir, n), depth + 1);
      else {
        const m = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(n);
        if (m) rollouts.set(m[1], join(dir, n));
      }
    }
  };
  walk(CODEX_DIR, 0);
  return rollouts.get(sessionId) ?? null;
}

function readTail(path: string): string {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function codexTokens(sessionId: string): number | null {
  const path = findRollout(sessionId);
  if (!path) return null;
  const lines = readTail(path).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"token_count"')) continue;
    try {
      const t = JSON.parse(lines[i]).payload?.info?.total_token_usage;
      if (t) return Math.max(0, (t.input_tokens ?? 0) - (t.cached_input_tokens ?? 0)) + (t.output_tokens ?? 0);
    } catch {
      // A torn first line of the tail; keep looking.
    }
  }
  return null;
}

const UNIT: Record<string, number> = { "": 1, K: 1e3, M: 1e6, B: 1e9 };
function metricTokens(metrics: AgentRecord["sessionMetrics"]): number | null {
  const value = metrics?.find((m) => m.label === "Tokens")?.value;
  if (!value) return null;
  let sum = 0;
  let found = false;
  for (const m of value.matchAll(/([\d.]+)\s*([KMB]?)/g)) {
    sum += Number(m[1]) * (UNIT[m[2]] ?? 1);
    found = true;
  }
  return found ? Math.round(sum) : null;
}

function costOf(id: string): Item {
  const empty: Item = { tokens: null, start: null, end: null };
  if (!ID_RE.test(id)) return empty;
  const path = findRecord(id);
  if (!path) return empty;
  let rec: AgentRecord;
  try {
    rec = JSON.parse(readFileSync(path, "utf8")) as AgentRecord;
  } catch {
    return empty;
  }
  const start = rec.createdAt ? Date.parse(rec.createdAt) : NaN;
  const end = rec.lastActivityAt ? Date.parse(rec.lastActivityAt) : NaN;
  let tokens: number | null = null;
  try {
    const provider = rec.provider ?? "";
    if (provider.startsWith("claude")) tokens = metricTokens(rec.sessionMetrics);
    else if (provider.startsWith("codex")) {
      const sid = rec.persistence?.sessionId;
      if (sid && ID_RE.test(sid)) tokens = codexTokens(sid);
    }
  } catch {
    tokens = null;
  }
  return { tokens, start: Number.isNaN(start) ? null : start, end: Number.isNaN(end) ? null : end };
}

export function readCosts({ ids }: RpcInput<typeof costRpc>): RpcOutput<typeof costRpc> {
  const items: Record<string, Item> = {};
  for (const id of ids) items[id] = costOf(id);
  return { items };
}
