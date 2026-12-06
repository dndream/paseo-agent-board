/// <reference types="node" />
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { execCommand } from "@getpaseo/plugin/server";
import { readCoordinator } from "./today";

// Auto-cleanup of finished agents: keep the 10 most recent finished ones, hard-delete older ones.
// Finished = closed or error, or idle with no update for 2h. Never touched: running/initializing,
// waiting on a permission, internal agents, ancestors of any unfinished agent, and root Claude
// Opus agents (the orchestrator). The plugin SDK has no hard delete and no handle at startup, so
// listing and deletion go through the CLI bundled with the running daemon.

// Off by default: only logs what it would delete. Set AGENT_BOARD_CLEANUP=1 to really delete.
export const DRY_RUN = process.env.AGENT_BOARD_CLEANUP !== "1";
const KEEP = 10;
const IDLE_MS = 2 * 3600 * 1000;
const MAX_DELETE_PER_PASS = 25;
const PARENT_LABEL = "paseo.parent-agent-id";
const ID_RE = /^[A-Za-z0-9_-]{8,}$/;

/** One row of `paseo agent ls --json -a -g`. */
interface Listed {
  id: string;
  name?: string | null;
  provider: string;
  status: string;
  updatedAt?: string | null;
  archivedAt?: string | null;
  labels?: Record<string, string> | null;
  internal?: boolean;
  requiresAttention?: boolean;
  attentionReason?: string | null;
  pendingPermissions?: readonly unknown[] | null;
}

function timeOf(iso: string | null | undefined): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? 0 : t;
}

function waitsOnPermission(a: Listed): boolean {
  return (a.pendingPermissions?.length ?? 0) > 0 || a.attentionReason === "permission";
}

function isFinished(a: Listed, now: number): boolean {
  if (a.status !== "idle" && a.status !== "closed" && a.status !== "error") return false;
  if (waitsOnPermission(a)) return false;
  if (a.status === "closed" || a.status === "error") return true;
  return a.status === "idle" && now - timeOf(a.updatedAt) > IDLE_MS;
}

function parentOf(a: Listed): string | null {
  return a.labels?.[PARENT_LABEL] ?? null;
}

// CLI provider reads "provider/model", e.g. "claude/claude-opus-5-5".
function isRootOpus(a: Listed): boolean {
  const [provider, ...rest] = a.provider.toLowerCase().split("/");
  return provider.startsWith("claude") && rest.join("/").includes("opus") && !parentOf(a);
}

function cliPath(): string | null {
  const candidates: string[] = [];
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  if (resources) candidates.push(join(resources, "bin", "paseo.cmd"), join(resources, "bin", "paseo"));
  const exeDir = dirname(process.execPath);
  candidates.push(
    join(exeDir, "resources", "bin", "paseo.cmd"),
    join(exeDir, "..", "bin", "paseo.cmd"),
    join(exeDir, "bin", "paseo.cmd"),
  );
  if (process.env.LOCALAPPDATA) {
    candidates.push(join(process.env.LOCALAPPDATA, "Programs", "Paseo", "resources", "bin", "paseo.cmd"));
  }
  return candidates.find((p) => existsSync(p)) ?? null;
}

function label(a: Listed): string {
  const title = (a.name ?? "").replace(/\S+@\S+/g, "•••").slice(0, 60);
  return `${a.id.slice(0, 8)} "${title}"`;
}

/** Picks the agents to delete. Exported for the dry run log. */
export function plan(
  agents: readonly Listed[],
  now: number,
  coordinatorId?: string | null,
): { remove: Listed[]; keep: number; protectedCount: number } {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const protectedIds = new Set<string>();
  const protectChain = (startId: string) => {
    let cur: string | null = startId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      protectedIds.add(cur);
      cur = byId.get(cur) ? parentOf(byId.get(cur) as Listed) : null;
    }
  };
  if (coordinatorId) protectChain(coordinatorId);
  for (const a of agents) {
    if (isRootOpus(a) || a.internal) protectedIds.add(a.id);
    if (isFinished(a, now)) continue;
    // Unfinished: protect itself and every ancestor.
    protectChain(a.id);
  }
  const finished = agents
    .filter((a) => isFinished(a, now) && !protectedIds.has(a.id) && ID_RE.test(a.id))
    .sort((a, b) => timeOf(b.updatedAt) - timeOf(a.updatedAt));
  return { remove: finished.slice(KEEP), keep: Math.min(KEEP, finished.length), protectedCount: protectedIds.size };
}

let running = false;

async function listAll(cli: string): Promise<Listed[]> {
  const out = await execCommand(cli, ["agent", "ls", "--json", "-a", "-g"], {
    shell: true,
    timeout: 60_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  const parsed: unknown = JSON.parse(out.stdout);
  if (!Array.isArray(parsed)) throw new Error("agent list is not an array");
  return parsed.filter(
    (a): a is Listed => typeof a?.id === "string" && typeof a?.status === "string" && typeof a?.provider === "string",
  );
}

export async function cleanupPass(dryRun: boolean): Promise<void> {
  if (running) return;
  running = true;
  try {
    const cli = cliPath();
    if (!cli) {
      console.error("agent-board cleanup: paseo CLI not found next to the daemon; skipped");
      return;
    }
    const agents = await listAll(cli);
    const { agentId: coordinatorId } = await readCoordinator();
    const { remove, keep, protectedCount } = plan(agents, Date.now(), coordinatorId);
    const mode = dryRun ? "dry-run" : "live";
    console.log(
      `agent-board cleanup (${mode}): ${agents.length} agents, ${protectedCount} protected, keep ${keep} finished, delete ${remove.length}`,
    );
    if (remove.length === 0) return;
    const batch = remove.slice(0, MAX_DELETE_PER_PASS);
    if (dryRun) {
      for (const a of batch) console.log(`agent-board cleanup (dry-run): would delete ${label(a)}`);
      return;
    }
    for (const a of batch) {
      try {
        await execCommand(cli, ["agent", "delete", a.id], { shell: true, timeout: 60_000 });
        console.log(`agent-board cleanup: deleted ${label(a)}`);
      } catch (e) {
        console.error(`agent-board cleanup: delete failed ${label(a)}: ${(e as Error).message}`);
      }
    }
  } catch (e) {
    console.error(`agent-board cleanup: pass skipped: ${(e as Error).message}`);
  } finally {
    running = false;
  }
}
