import { execCommand } from "@getpaseo/plugin/server";
import type { RpcOutput } from "@getpaseo/plugin";
import type { coordinatorRpc, todayRpc } from "../shared/today";

// Project repository to read. Set AGENT_BOARD_REPO; empty disables these reads.
const REPO = process.env.AGENT_BOARD_REPO ?? "";
// Git ref whose blob reads "owner <agentId> <uuid>" while a coordinator holds it.
const COORD_REF = process.env.AGENT_BOARD_COORD_REF ?? "refs/board/coordinator";

/** Subjects that count as a merge: start with "병합" or contain "merge" (any case). */
export function countMerges(subjects: string): number {
  return subjects
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.startsWith("병합") || /merge/i.test(s)).length;
}

export async function readMerges(): Promise<RpcOutput<typeof todayRpc>> {
  if (!REPO) return { merges: null };
  try {
    // Read-only: log of main since local midnight.
    const out = await execCommand("git", ["-C", REPO, "log", "--since=midnight", "--format=%s", "main"], {
      timeout: 20_000,
      encoding: "utf8",
    });
    return { merges: countMerges(out.stdout) };
  } catch {
    return { merges: null };
  }
}

/** Parses the coordinator ref blob: "owner <agentId> <uuid>" -> agentId, else null. */
export function parseCoordinator(text: string): string | null {
  const m = /^owner\s+([A-Za-z0-9_-]+)/m.exec(text.trim());
  return m ? m[1] : null;
}

export async function readCoordinator(): Promise<RpcOutput<typeof coordinatorRpc>> {
  if (!REPO) return { agentId: null };
  try {
    const out = await execCommand("git", ["-C", REPO, "cat-file", "-p", COORD_REF], {
      timeout: 10_000,
      encoding: "utf8",
    });
    return { agentId: parseCoordinator(out.stdout) };
  } catch {
    return { agentId: null };
  }
}
