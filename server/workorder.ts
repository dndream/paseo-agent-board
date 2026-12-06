import { readFile } from "node:fs/promises";
import type { RpcOutput } from "@getpaseo/plugin";
import type { workorderRpc } from "../shared/workorder";

// Work-order CSV to summarise. Set AGENT_BOARD_WORKORDER to its full path; empty hides it.
const CSV_PATH = process.env.AGENT_BOARD_WORKORDER ?? "";
export const PHASE_KEYS = ["P0", "P1", "P2", "P3", "P4"] as const;
const NAME_MAX = 96;
const OWNER_MAX = 36;

type Result = RpcOutput<typeof workorderRpc>;
type TaskRow = Result["phases"][number]["tasks"][number];

const clip = (text: string, max: number) => {
  const s = text.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

const statusRank = (status: string): number => {
  if (status === "진행") return 0;
  if (status === "막힘") return 1;
  if (status === "검증 대기") return 2;
  return 3;
};

/** Quoted CSV (RFC 4180 subset): quotes, doubled quotes, CRLF or LF, newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c !== "")) rows.push(row);
  }
  return rows;
}

/** Data rows only: first column a number, second column an ID such as "P1-C3". */
export function summarise(text: string): Result {
  const buckets = new Map<string, TaskRow[]>(PHASE_KEYS.map((k) => [k, []]));
  for (const r of parseCsv(text)) {
    if (!/^\d+$/.test((r[0] ?? "").trim())) continue;
    const id = (r[1] ?? "").trim();
    const m = /^(P\d)-/.exec(id);
    if (!m) continue;
    const list = buckets.get(m[1]);
    if (!list) continue;
    list.push({
      id,
      name: clip(r[3] ?? "", NAME_MAX),
      status: (r[4] ?? "").trim() || "대기",
      owner: clip(r[5] ?? "", OWNER_MAX),
    });
  }
  return {
    ok: true,
    phases: PHASE_KEYS.map((key) => {
      const tasks = (buckets.get(key) ?? []).slice().sort((a, b) => statusRank(a.status) - statusRank(b.status));
      const activeTasks = tasks.filter((t) => t.status === "진행");
      const blockedCount = tasks.filter((t) => t.status === "막힘").length;
      const firstActive = activeTasks[0] ?? null;
      return {
        key,
        remaining: tasks.length,
        activeCount: activeTasks.length,
        blockedCount,
        active: firstActive ? { id: firstActive.id, name: firstActive.name } : null,
        tasks,
      };
    }),
  };
}

export async function readWorkorder(): Promise<Result> {
  if (!CSV_PATH) return { ok: false, phases: [] };
  try {
    return summarise(await readFile(CSV_PATH, "utf8"));
  } catch {
    return { ok: false, phases: [] };
  }
}
