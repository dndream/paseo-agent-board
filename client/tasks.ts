import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { MERGE_WORDS, REVIEW_WORDS, inferRole, inTasks } from "../shared/roles";
import { type BoardStatus, boardStatus } from "./format";

export type Stage = "impl" | "review" | "merge";
export const STAGES: readonly Stage[] = ["impl", "review", "merge"];
export const STAGE_LABEL: Record<Stage, string> = { impl: "구현", review: "리뷰", merge: "통합" };

const KEY_RE = /^\s*\[([^\]]{1,24})\]/;
const DAY_MS = 24 * 3600 * 1000;

export type AgentLike = Pick<
  PluginAgentSnapshot,
  | "title"
  | "provider"
  | "model"
  | "workspace"
  | "status"
  | "attentionReason"
  | "requiresAttention"
  | "lastActivityAt"
  | "background"
  | "backgroundWork"
>;

/** "k:B2" for "[B2] ..." titles, else "w:" plus the workspace key. */
export function taskKey(agent: AgentLike): string {
  const match = agent.title ? KEY_RE.exec(agent.title) : null;
  return match ? `k:${match[1].trim()}` : `w:${agent.workspace.key}`;
}

export function stageOf(agent: AgentLike): Stage {
  const title = (agent.title ?? "").toLowerCase();
  if (MERGE_WORDS.some((w) => title.includes(w))) return "merge";
  if (REVIEW_WORDS.some((w) => title.includes(w))) return "review";
  if (inferRole(agent.provider, agent.model).reviewer) return "review";
  return "impl";
}

export function isTaskAgent(agent: AgentLike): boolean {
  if (agent.background) return false;
  const role = inferRole(agent.provider, agent.model);
  // A "[KEY] ..." titled Opus is a worker the orchestrator dispatched, though its role rule says "lead".
  return inTasks(role) || (role.kind === "lead" && KEY_RE.test(agent.title ?? ""));
}

const ERROR_FRESH_MS = 30 * 60 * 1000;

/** boardStatus, except an error with no activity for 30 min is stale (archived or gone) and reads as done. */
export function liveStatus(
  agent: Pick<AgentLike, "status" | "attentionReason" | "requiresAttention" | "lastActivityAt"> & {
    backgroundWork?: { count: number };
  },
  now: number,
): BoardStatus {
  const s = boardStatus(agent);
  // A finished turn that left shells or monitors running is still working.
  if ((s === "idle" || s === "done") && (agent.backgroundWork?.count ?? 0) > 0) return "running";
  if (s !== "error") return s;
  const t = Date.parse(agent.lastActivityAt);
  return Number.isNaN(t) || now - t > ERROR_FRESH_MS ? "done" : s;
}

export function isActiveTask(agent: AgentLike, now: number): boolean {
  const s = liveStatus(agent, now);
  if (s === "running" || s === "permission" || s === "error") return true;
  const t = Date.parse(agent.lastActivityAt);
  return !Number.isNaN(t) && now - t < DAY_MS;
}

/** Title without the leading "[KEY]". */
export function stripKey(title: string | null): string {
  return (title ?? "").replace(KEY_RE, "").trim();
}
