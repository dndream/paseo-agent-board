import { type PluginHostProps, useAgents } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { Pulse } from "./board";
import { useUnreadCount } from "./chat";
import { boardStatus } from "./format";
import { GOLD } from "./look";

// 작업판 sidebar row badge and the folded chat rail. Counts come from the client agent store
// (free) and the chat's shared 60s list (unread).

type Theme = PluginHostProps["theme"];

const CRIMSON = "#c43c4e";
const NUM = { fontSize: 12, fontVariant: ["tabular-nums" as const] };

const capped = (n: number) => (n > 99 ? "99+" : String(n));

function Dot({ color, pulse }: { color: string; pulse: boolean }) {
  return (
    <Pulse active={pulse}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
    </Pulse>
  );
}

function UnreadPill({ count }: { count: number }) {
  return (
    <View
      style={{
        minWidth: 18,
        height: 16,
        paddingHorizontal: 4,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: CRIMSON,
      }}
    >
      <Text style={{ ...NUM, fontSize: 11, fontWeight: "700", color: "#fff" }}>{capped(count)}</Text>
    </View>
  );
}

/** "● 3" running (gold, pulsing) or errors (crimson), then a crimson unread-chat pill. */
export function BoardBadge({ theme }: { theme: Theme }) {
  const running = useAgents({
    where: (a) => !a.background && (a.status === "running" || a.status === "initializing"),
  }).length;
  const errors = useAgents({ where: (a) => !a.background && boardStatus(a) === "error" }).length;
  const unread = useUnreadCount();
  const count = errors > 0 ? errors : running;
  if (count === 0 && unread === 0) return null;
  const label = [
    errors > 0 ? `오류 ${errors}` : running > 0 ? `실행 중 ${running}` : "",
    unread > 0 ? `안 읽은 대화 ${unread}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <View accessibilityLabel={label} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {count > 0 ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Dot color={errors > 0 ? CRIMSON : GOLD} pulse={errors === 0} />
          <Text style={{ ...NUM, color: errors > 0 ? CRIMSON : theme.colors.foregroundMuted, fontWeight: "600" }}>
            {capped(count)}
          </Text>
        </View>
      ) : null}
      {unread > 0 ? <UnreadPill count={unread} /> : null}
    </View>
  );
}

export const RAIL = 36;

/** Folded 대화방: a slim rail with the chat icon and the unread count. Press to unfold. */
export function ChatRail({ theme, onExpand }: { theme: Theme; onExpand: () => void }) {
  const unread = useUnreadCount();
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={unread > 0 ? `대화방 펼치기, 안 읽은 메시지 ${unread}` : "대화방 펼치기"}
      onPress={onExpand}
      style={({ pressed }) => ({
        width: RAIL,
        alignItems: "center",
        paddingTop: 12,
        gap: 10,
        borderLeftWidth: 1,
        borderLeftColor: c.border,
        backgroundColor: pressed ? c.surface2 : c.surface1,
      })}
    >
      <Icon name="ChevronLeft" size={15} color={c.foregroundMuted} />
      <Icon name="MessagesSquare" size={16} color={c.accent} />
      {unread > 0 ? <UnreadPill count={unread} /> : null}
      <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600", lineHeight: 16, textAlign: "center" }}>
        {"대\n화\n방"}
      </Text>
    </Pressable>
  );
}
