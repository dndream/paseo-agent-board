// Role inferred from an agent's provider and model. Edit this table to change the board's roles.
// Rules are checked top to bottom; the first match wins. `provider` and `model` are lowercase
// substrings; an empty list matches anything.
//   kind "lead"    -> 총괄 card (top left)
//   kind "advisor" -> 어드바이저 card (top right); Fable and Neon
//   kind "worker"  -> task rows only
//   reviewer: true -> the agent counts as the 리뷰 stage of its task even without "review" in the title
// Neon is both: the newest open Neon/Fable fills the advisor card, and Neon agents also appear in
// task rows as reviewers. Fable stays out of task rows.

import type { FaceChar } from "./faces";

export type RoleKind = "lead" | "advisor" | "worker";

export interface RoleRule {
  readonly label: string;
  readonly provider: readonly string[];
  readonly model: readonly string[];
  readonly kind: RoleKind;
  readonly reviewer?: boolean;
  readonly inTasks?: boolean;
  /** Avatar slot (colour and label). 통합 uses the lead slot. */
  readonly face?: FaceChar;
}

export const ROLE_RULES: readonly RoleRule[] = [
  { label: "전문가(Fable)", provider: [], model: ["fable"], kind: "advisor", face: "expert" },
  {
    label: "감사(Neon·2)",
    provider: ["antigravity-2"],
    model: ["neon"],
    kind: "advisor",
    reviewer: true,
    inTasks: true,
    face: "audit2",
  },
  {
    label: "감사(Neon)",
    provider: ["antigravity"],
    model: ["neon"],
    kind: "advisor",
    reviewer: true,
    inTasks: true,
    face: "audit1",
  },
  { label: "작업자(Hydrogen)", provider: ["antigravity"], model: ["hydrogen"], kind: "worker", face: "fast" },
  { label: "실무(Opus·AG)", provider: ["antigravity"], model: ["opus"], kind: "worker", face: "indie" },
  { label: "실무(Opus·Pro)", provider: ["claude-pro"], model: ["opus"], kind: "worker", face: "alt" },
  { label: "보조(Sonnet·Pro)", provider: ["claude-pro"], model: ["sonnet"], kind: "worker", reviewer: true, face: "aux" },
  { label: "작업자(Sonnet)", provider: [], model: ["sonnet"], kind: "worker", reviewer: true, face: "worker" },
  { label: "비상(Haiku)", provider: [], model: ["haiku"], kind: "worker", face: "spare" },
  { label: "보조(Sonnet·Pro)", provider: ["claude-pro"], model: [], kind: "worker", reviewer: true, face: "aux" },
  { label: "정찰(MiniMax)", provider: ["openrouter"], model: ["minimax"], kind: "worker", face: "scout" },
  { label: "추적(DeepSeek)", provider: ["openrouter"], model: ["deepseek"], kind: "worker", face: "trace" },
  { label: "정찰(OpenRouter)", provider: ["openrouter"], model: [], kind: "worker", face: "scout" },
  { label: "설계(Opus)", provider: ["claude"], model: ["opus"], kind: "lead", face: "lead" },
  {
    label: "검수(Astra·RO)",
    provider: ["codex-readonly"],
    model: ["astra"],
    kind: "worker",
    reviewer: true,
    face: "review",
  },
  { label: "검수(Codex·RO)", provider: ["codex-readonly"], model: [], kind: "worker", reviewer: true, face: "review2" },
  { label: "고난도(Astra)", provider: ["codex"], model: ["astra"], kind: "worker", face: "senior" },
  { label: "구현(Sol)", provider: ["codex"], model: [], kind: "worker", face: "impl" },
];

export const DEFAULT_ROLE: RoleRule = { label: "작업자", provider: [], model: [], kind: "worker", face: "worker" };

function matches(value: string, needles: readonly string[]): boolean {
  return needles.length === 0 || needles.some((needle) => value.includes(needle));
}

export function inferRole(provider: string, model: string | null): RoleRule {
  const p = provider.toLowerCase();
  const m = (model ?? "").toLowerCase();
  return (
    ROLE_RULES.find((rule) => matches(p, rule.provider) && matches(m, rule.model)) ?? DEFAULT_ROLE
  );
}

/** Concise human-readable model tag from the actual runtime model ID. */
export function shortModel(model: string | null): string | null {
  if (!model) return null;
  const m = model.toLowerCase();
  if (m.includes("fable")) return "Fable";
  if (m.includes("opus")) return "Opus";
  if (m.includes("sonnet")) return "Sonnet";
  if (m.includes("haiku")) return "Haiku";
  if (m.includes("neon")) return "Neon";
  if (m.includes("hydrogen")) return "Hydrogen";
  if (m.includes("astra")) return "Astra";
  if (m.includes("sol")) return "Sol";
  if (m.includes("minimax")) return "MiniMax";
  if (m.includes("deepseek")) return "DeepSeek";
  const tail = model.split("/").pop() ?? model;
  return tail.length > 14 ? `${tail.slice(0, 14)}…` : tail;
}

/** True when the agent belongs in the task rows. */
export function inTasks(role: RoleRule): boolean {
  return role.kind === "worker" || role.inTasks === true;
}

// Task stage words, matched case-insensitively against the agent title.
export const REVIEW_WORDS: readonly string[] = ["review", "리뷰", "감수"];
export const MERGE_WORDS: readonly string[] = ["통합", "merge", "integrat"];
