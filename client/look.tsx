import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import type { FaceChar } from "../shared/faces";
import type { RoleRule } from "../shared/roles";
import type { Stage } from "./tasks";

// Shared look: dark palette, role colours and icons, size scale.

type Theme = PluginHostProps["theme"];

// Dark themes: near-black navy, muted gold, deep crimson, parchment
// text. Every text colour here is >= 4.5:1 on surface0..surface2. Light themes keep the host
// theme (no fixed dark palette on a light app).
export const GOLD = "#d1ab62";
const DARK_COLORS: Theme["colors"] = {
  surface0: "#0b0f1a",
  surface1: "#121827",
  surface2: "#1a2236",
  border: "#253048",
  foreground: "#ebe4d2",
  foregroundMuted: "#9aa3b5",
  accent: GOLD,
  accentForeground: "#141008",
  statusSuccess: "#49b69a",
  statusWarning: "#e6a44e",
  statusDanger: "#e06270",
};
const DARK_THEME: Theme = { colors: DARK_COLORS };

function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})/i.exec(hex.trim());
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** The dark palette on a dark host theme; the host theme itself on a light one. */
export function darkTheme(theme: Theme): Theme {
  return luminance(theme.colors.surface0) > 0.4 ? theme : DARK_THEME;
}

export function isDark(theme: Theme): boolean {
  return theme === DARK_THEME;
}

/** Plugin-local accents: owner crimson, worker slate. Light themes fall back to theme colours. */
export interface Accents {
  masterFill: string;
  masterEdge: string;
  masterText: string;
  masterLabel: string;
  slate: string;
}
export function accents(theme: Theme): Accents {
  if (isDark(theme)) {
    return {
      masterFill: "#12323d",
      masterEdge: "#2f8694",
      masterText: "#ebf4f5",
      masterLabel: "#7ad0db",
      slate: "#161e30",
    };
  }
  const c = theme.colors;
  return {
    masterFill: c.accent,
    masterEdge: c.accent,
    masterText: c.accentForeground,
    masterLabel: c.accent,
    slate: c.surface1,
  };
}

export interface Sizes {
  wide: boolean;
  pct: number;
  label: number;
  title: number;
  small: number;
  pillW: number;
  pillH: number;
  pad: number;
  badge: number;
}

export const NARROW: Sizes = {
  wide: false,
  pct: 17,
  label: 12,
  title: 13,
  small: 11,
  pillW: 20,
  pillH: 8,
  pad: 10,
  badge: 24,
};

export const WIDE: Sizes = {
  wide: true,
  pct: 20,
  label: 13,
  title: 15,
  small: 12,
  pillW: 28,
  pillH: 10,
  pad: 14,
  badge: 28,
};

/** Wide when the plugin's own area is at least this many points across. */
export const WIDE_MIN = 680;
export const MAX_CONTENT = 1160;

/** Role edge colour per avatar slot (dark theme). */
const FACE_EDGE: Readonly<Record<FaceChar, string>> = {
  lead: GOLD,
  expert: "#a98ce0",
  audit1: "#df737a",
  audit2: "#6996eb",
  review: "#8f75c9",
  review2: "#b85c78",
  worker: "#c58fd6",
  aux: "#b5c2db",
  impl: "#d98d59",
  senior: "#cf5a58",
  owner: "#3ca3ad",
  alt: "#c8d2e6",
  fast: "#966ee0",
  indie: "#539ee6",
  scout: "#7c94a6",
  trace: "#8c7ce0",
  spare: "#9bc259",
};

/** Per-slot edge colour (hex), used for flow-box borders and tints. */
export function charEdge(char: FaceChar): string {
  return FACE_EDGE[char];
}

export function roleColor(role: RoleRule, theme: Theme): string {
  if (role.kind === "lead") return theme.colors.accent;
  if (isDark(theme)) {
    return role.face ? FACE_EDGE[role.face] : theme.colors.foregroundMuted;
  }
  if (role.label.includes("Fable")) return theme.colors.statusWarning;
  if (role.label.includes("Neon")) return theme.colors.statusSuccess;
  if (role.label.includes("Sonnet")) return theme.colors.statusDanger;
  return theme.colors.foregroundMuted;
}

/** Lucide icon for a role; inside a task the stage wins (리뷰 ShieldCheck, 통합 GitMerge). */
export function roleIcon(role: RoleRule, stage?: Stage, isCoordinator = false): string {
  if (isCoordinator) return "Crown";
  if (stage === "merge") return "GitMerge";
  if (stage === "review" || role.label.startsWith("검수") || role.label.startsWith("감사") || role.label.startsWith("감수")) {
    return "ShieldCheck";
  }
  if (role.kind === "lead") return "Compass";
  if (role.kind === "advisor") return "Sparkles";
  if (role.label.startsWith("정찰") || role.label.startsWith("추적")) return "Search";
  return "Hammer";
}

export const MASTER_ICON = "User";

export function sourceIcon(source: string | null): string {
  if (source === "claude") return "Bot";
  if (source === "codex") return "Code";
  if (source && /agy|antigravity|gemini/.test(source)) return "Gem";
  return "Gauge";
}

export function Tint({ color, opacity }: { color: string; opacity: number }) {
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: color, opacity }}
    />
  );
}

/** Lucide icon in a tinted circle of the given colour. */
export function Badge({ icon, color, size }: { icon: string; color: string; size: number }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: 1,
        borderColor: color,
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
      }}
    >
      <Tint color={color} opacity={0.18} />
      <Icon name={icon} size={Math.round(size * 0.58)} color={color} />
    </View>
  );
}
