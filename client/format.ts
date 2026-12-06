import type { PluginAgentSnapshot, PluginTheme } from "@getpaseo/plugin";

export type BoardStatus = "running" | "idle" | "permission" | "error" | "done";

export function boardStatus(
  agent: Pick<PluginAgentSnapshot, "status" | "attentionReason" | "requiresAttention">,
): BoardStatus {
  if (agent.attentionReason === "permission") return "permission";
  if (agent.status === "error" || agent.attentionReason === "error") return "error";
  if (agent.status === "running" || agent.status === "initializing") return "running";
  if (agent.status === "closed") return "done";
  if (agent.requiresAttention && agent.attentionReason === "finished") return "done";
  return "idle";
}

export const STATUS_LABEL: Record<BoardStatus, string> = {
  running: "작업 중",
  idle: "대기",
  permission: "권한 요청",
  error: "오류",
  done: "끝",
};

export function statusColor(status: BoardStatus, theme: PluginTheme): string {
  switch (status) {
    case "running":
      return theme.colors.accent;
    case "permission":
      return theme.colors.statusWarning;
    case "error":
      return theme.colors.statusDanger;
    default:
      return theme.colors.foregroundMuted;
  }
}

/** "12초", "3분", "1시간 5분" */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}초`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}분`;
  return `${Math.floor(m / 60)}시간 ${m % 60}분`;
}

/** Reset countdown as "Nd Nh" (or "Nh Nm" under a day). */
export function formatReset(iso: string | null | undefined, now: number): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const mins = Math.max(0, Math.floor((t - now) / 60000));
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  if (d > 0) return `${d}d ${h}h`;
  return `${h}h ${mins % 60}m`;
}
