import { View } from "react-native";
import type { FaceChar } from "../shared/faces";
import type { RoleRule } from "../shared/roles";
import type { BoardStatus } from "./format";
import { Badge } from "./look";
import type { Stage } from "./tasks";

// Agent avatars: a role icon in the slot colour, dimmed when done.

/** Slot of an agent. 통합 (merge) is done by the lead. */
export function charOf(role: RoleRule, stage?: Stage): FaceChar {
  if (stage === "merge") return "lead";
  if (role.kind === "lead") return "lead";
  return role.face ?? "worker";
}

const CHAR_NAME: Readonly<Record<FaceChar, string>> = {
  lead: "총괄",
  expert: "전문가",
  audit1: "감사 1",
  audit2: "감사 2",
  review: "검수",
  review2: "검수 2",
  impl: "구현",
  worker: "작업자",
  aux: "보조",
  senior: "고난도",
  owner: "오너",
  alt: "대체 총괄",
  fast: "반복",
  indie: "독립 실무",
  scout: "정찰",
  trace: "추적",
  spare: "비상",
};

/** Short role word for name rows: 총괄 / 전문가 / 감사 / 검수 / 정찰 / 추적 / 설계 / 구현 / 작업자 / 통합. */
export function roleWord(role: RoleRule, stage?: Stage, isCoordinator = false): string {
  if (isCoordinator) return "총괄";
  if (stage === "merge") return "통합";
  if (role.label.includes("Fable")) return "전문가";
  if (role.kind === "lead") return "설계";
  if (role.label.startsWith("감사")) return "감사";
  if (role.label.startsWith("검수") || role.label.startsWith("감수")) return "검수";
  if (role.label.startsWith("정찰")) return "정찰";
  if (role.label.startsWith("추적")) return "추적";
  if (role.label.startsWith("고난도")) return "고난도";
  if (role.label.startsWith("구현")) return "구현";
  if (role.label.startsWith("보조")) return "보조";
  if (role.label.startsWith("실무")) return "실무";
  if (role.label.startsWith("비상")) return "비상";
  return "작업자";
}

/** Avatar slot of an agent. */
export function faceOf(role: RoleRule, _ownerFacing?: boolean, stage?: Stage): FaceChar {
  if (role.label.includes("Fable")) return "expert";
  return charOf(role, stage);
}

/** Display name of a slot. */
export function charName(char: FaceChar): string {
  return CHAR_NAME[char];
}

/** "총괄 · 검수" style name; a single word when role and slot say the same thing. */
export function personaName(role: RoleRule, char: FaceChar, stage?: Stage, isCoordinator = false): string {
  const word = roleWord(role, stage, isCoordinator);
  return word === CHAR_NAME[char] ? word : `${word} · ${CHAR_NAME[char]}`;
}

export const MASTER_NAME = CHAR_NAME.owner;

export interface FaceProps {
  char: FaceChar;
  status: BoardStatus;
  size: number;
  /** Ring colour (role colour). */
  color: string;
  /** Lucide icon. */
  icon: string;
  /** Agent id (unused; kept for callers). */
  seed?: string;
  /** Unused; kept for callers. */
  live?: boolean;
}

export function Face({ status, size, color, icon }: FaceProps) {
  return (
    <View style={{ opacity: status === "done" ? 0.6 : 1 }}>
      <Badge icon={icon} color={color} size={size} />
    </View>
  );
}
