import { useEffect, useMemo, useRef, useState } from "react";
import type {
  PluginClientContext,
  PluginHostProps,
  PluginScreenProps,
  PluginSidebarItemProps,
  PluginSidebarViewProps,
} from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { PanResponder, View, type ViewStyle } from "react-native";
import { Board, type OpenAgent } from "./client/board";
import { BoardBadge, ChatRail } from "./client/badges";
import { ChatRoom } from "./client/chat";
import { darkTheme } from "./client/look";
import { layoutGetRpc, layoutSetRpc } from "./shared/faces";

const DOCK_MIN = 1100;
const CHAT_MIN = 320;
const CHAT_MAX_FRAC = 0.65;
const CHAT_DEFAULT_FRAC = 0.36;
const HANDLE = 8;
type MaybeWidth = number | null;

// Chat width survives remounts in memory; the plugin server keeps it across app restarts.
let rememberedWidth: number | null = null;
let widthLoaded = false;
let rememberedCollapsed = false;

function clampChat(w: number, total: number): number {
  return Math.round(Math.max(CHAT_MIN, Math.min(w, total * CHAT_MAX_FRAC)));
}

const RESIZE_CURSOR = { cursor: "col-resize" } as unknown as ViewStyle;

/** Draggable divider; reports horizontal movement since the press began. */
function Divider({
  color,
  grip,
  onDrag,
  onEnd,
}: {
  color: string;
  grip: string;
  onDrag: (dx: number) => void;
  onEnd: () => void;
}) {
  const handlers = useRef({ onDrag, onEnd });
  handlers.current = { onDrag, onEnd };
  const [active, setActive] = useState(false);
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => setActive(true),
        onPanResponderMove: (_e, g) => handlers.current.onDrag(g.dx),
        onPanResponderRelease: () => {
          setActive(false);
          handlers.current.onEnd();
        },
        onPanResponderTerminate: () => {
          setActive(false);
          handlers.current.onEnd();
        },
      }),
    [],
  );
  return (
    <View
      {...responder.panHandlers}
      accessibilityRole="adjustable"
      accessibilityLabel="대화방 너비 조절"
      style={[
        {
          width: HANDLE,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: active ? `${grip}1f` : "transparent",
        },
        RESIZE_CURSOR,
      ]}
    >
      <View
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          left: HANDLE / 2,
          width: 1,
          backgroundColor: active ? grip : color,
        }}
      />
      <View
        style={{
          width: 3,
          height: 28,
          borderRadius: 2,
          backgroundColor: active ? grip : color,
          opacity: active ? 0.95 : 0.7,
        }}
      />
    </View>
  );
}

// Wide (>= 1100pt): the room is docked on the right of the board behind a draggable divider, and
// a chevron in its header folds it to a slim rail. Narrower: the board's 대화방 button swaps to the
// room in place.
function Home({ theme: hostTheme, layout, openAgent }: Pick<PluginHostProps, "theme" | "layout"> & { openAgent: OpenAgent }) {
  const theme = darkTheme(hostTheme);
  const [chat, setChat] = useState(false);
  const [width, setWidth] = useState(0);
  const [chatWidth, setChatWidth] = useState<MaybeWidth>(rememberedWidth);
  const [collapsed, setCollapsed] = useState(rememberedCollapsed);
  const dragStart = useRef<MaybeWidth>(null);
  const getLayout = useRpc(layoutGetRpc);
  const setLayout = useRpc(layoutSetRpc);
  const docked = !layout.compact && width >= DOCK_MIN;

  useEffect(() => {
    if (widthLoaded) return;
    widthLoaded = true;
    getLayout({})
      .then((out) => {
        if (out.chatWidth != null && rememberedWidth == null) {
          rememberedWidth = out.chatWidth;
          setChatWidth(out.chatWidth);
        }
        rememberedCollapsed = out.chatCollapsed;
        setCollapsed(out.chatCollapsed);
      })
      .catch(() => {
        // Defaults; drag and fold still work for this session.
      });
  }, [getLayout]);

  const current = clampChat(chatWidth ?? width * CHAT_DEFAULT_FRAC, width);
  const onDrag = (dx: number) => {
    if (dragStart.current == null) dragStart.current = current;
    const next = clampChat(dragStart.current - dx, width);
    rememberedWidth = next;
    setChatWidth(next);
  };
  const onEnd = () => {
    dragStart.current = null;
    if (rememberedWidth != null) setLayout({ chatWidth: rememberedWidth }).catch(() => undefined);
  };
  const fold = (next: boolean) => {
    rememberedCollapsed = next;
    setCollapsed(next);
    setLayout({ chatCollapsed: next }).catch(() => undefined);
  };

  return (
    <View
      style={{ flex: 1, flexDirection: "row", backgroundColor: theme.colors.surface0 }}
      onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
    >
      {docked ? (
        <>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Board theme={theme} layout={layout} openAgent={openAgent} />
          </View>
          {collapsed ? (
            <ChatRail theme={theme} onExpand={() => fold(false)} />
          ) : (
            <>
              <Divider color={theme.colors.border} grip={theme.colors.accent} onDrag={onDrag} onEnd={onEnd} />
              <View style={{ width: current }}>
                <ChatRoom theme={theme} layout={layout} openAgent={openAgent} onCollapse={() => fold(true)} />
              </View>
            </>
          )}
        </>
      ) : chat ? (
        <ChatRoom theme={theme} layout={layout} openAgent={openAgent} onBack={() => setChat(false)} />
      ) : (
        <Board theme={theme} layout={layout} openAgent={openAgent} onOpenChat={() => setChat(true)} />
      )}
    </View>
  );
}

function BoardScreen({ theme, layout, navigation }: PluginScreenProps) {
  const openAgent: OpenAgent = navigation
    ? (ref) => navigation.openAgent({ agentId: ref.id, serverId: ref.hostId })
    : null;
  return <Home theme={theme} layout={layout} openAgent={openAgent} />;
}

function BoardView({ theme, layout, navigation }: PluginSidebarViewProps) {
  return <Home theme={theme} layout={layout} openAgent={navigation.openAgent} />;
}

function BoardItem({ currentScreen, openScreen, theme }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="LayoutDashboard"
      active={currentScreen?.screenId === "board"}
      trailing={<BoardBadge theme={theme} />}
      onPress={() => openScreen({ screenId: "board" })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "board", title: "작업판", Component: BoardScreen });
  client.addSidebarHeaderItem({ id: "board", title: "작업판", Component: BoardItem });
  client.addSidebarView({
    id: "board",
    title: "작업판",
    description: "에이전트별 역할·상태와 계정 사용량",
    Component: BoardView,
  });
  return () => {};
}
