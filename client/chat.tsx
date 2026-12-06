import {
  type PluginHostProps,
  type PluginPaseoApi,
  useAgent,
  useAgents,
  usePaseo,
  useRpc,
} from "@getpaseo/plugin/client";
import { type ReactNode, memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type RoleRule, inferRole } from "../shared/roles";
import { MERGE_WORDS } from "../shared/roles";
import { type OpenAgent, useCoordinatorId } from "./board";
import { Body, MAX_FEEDS, type Msg, type MsgList, hhmm, isSilentAck, maskEmails, useFeeds } from "./feed";
import { MASTER_ICON, accents, charEdge, roleColor, roleIcon } from "./look";
import { type FaceChar, layoutGetRpc, layoutSetRpc } from "../shared/faces";
import { Face, MASTER_NAME, charName, faceOf, personaName } from "./faces";
import { boardStatus } from "./format";
import type { Stage } from "./tasks";

// Read-only "대화방": user and assistant messages of recent agents, merged by time.

type Theme = PluginHostProps["theme"];
type Paseo = PluginPaseoApi;
type ListResult = Awaited<ReturnType<Paseo["agents"]["list"]>>;
type ListedAgent = ListResult["entries"][number]["agent"];
type IdSet = ReadonlySet<AgentId>;
type AgentId = string;
type IdMap = ReadonlyMap<AgentId, AgentId>;
type ScrollRef = ScrollView | null;
type Flag = boolean;
type AgentList = readonly ChatAgent[];

const LIST_POLL_MS = 60_000;
const WINDOW_MS = 48 * 3600 * 1000;
const PARENT_LABEL = "paseo.parent-agent-id";

interface ChatAgent {
  id: string;
  title: string;
  role: RoleRule;
  parentId: string | null;
  /** Provider / model, for the detail line. */
  model: string;
  /** Latest activity, ms. */
  activity: number;
}

type Listener = () => void;
type Unsub = () => void;
type SetTimeoutFn = typeof setTimeoutFn;
type Timer = ReturnType<SetTimeoutFn>;
const setTimeoutFn = setTimeout;
type Load = () => Promise<Done>;
type Done = void;

function activityOf(agent: ListedAgent): number {
  const times = [agent.updatedAt, agent.lastUserMessageAt].map((t) => (t ? Date.parse(t) : NaN));
  return Math.max(...times.filter((t) => !Number.isNaN(t)), 0);
}

// Agent list: non-archived, active in the last 48h, newest first, at most 12. One shared 60s
// poll for every mounted room and sidebar badge.
const listeners = new Set<Listener>();
let current: AgentList = [];
type SetIntervalFn = typeof setInterval;
type PollTimer = ReturnType<SetIntervalFn> | null;
let pollTimer: PollTimer = null;
let loadNow: Load | null = null;

function startPoll(paseo: Paseo): void {
  const load: Load = async () => {
    try {
      const result = await paseo.agents.list({
        filter: { includeArchived: false },
        sort: [{ key: "updated_at", direction: "desc" }],
        page: { limit: 60 },
      });
      const cutoff = Date.now() - WINDOW_MS;
      const next = result.entries
        .map((entry) => entry.agent)
        .filter((a) => !a.archivedAt && !a.internal && activityOf(a) >= cutoff)
        .sort((a, b) => activityOf(b) - activityOf(a))
        .slice(0, MAX_FEEDS)
        .map<ChatAgent>((a) => ({
          id: a.id,
          title: maskEmails(a.title ?? ""),
          role: inferRole(a.provider, a.model),
          parentId: a.labels[PARENT_LABEL] ?? null,
          model: maskEmails([a.provider, a.model].filter(Boolean).join(" · ")),
          activity: activityOf(a),
        }));
      if (sameAgents(current, next)) return;
      current = next;
      for (const l of listeners) l();
    } catch {
      // Keep the previous list; the next poll retries.
    }
  };
  loadNow = load;
  void load();
  pollTimer = setInterval(() => void load(), LIST_POLL_MS);
}

function useChatAgents(): AgentList {
  const paseo = usePaseo();
  const subscribe = useCallback(
    (l: Listener): Unsub => {
      listeners.add(l);
      if (!pollTimer) startPoll(paseo);
      return () => {
        listeners.delete(l);
        if (listeners.size === 0 && pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
          loadNow = null;
        }
      };
    },
    [paseo],
  );
  return useSyncExternalStore(subscribe, () => current, () => current);
}

// --- 대화방 last-read time (persisted in state/layout.json) ---
const readListeners = new Set<Listener>();
let lastRead = 0;
let readLoaded = false;
let saveTimer: Timer | null = null;
const SAVE_DELAY_MS = 5_000;

function setLastRead(at: number): void {
  if (at <= lastRead) return;
  lastRead = at;
  for (const l of readListeners) l();
}
function subscribeRead(l: Listener): Unsub {
  readListeners.add(l);
  return () => readListeners.delete(l);
}

function useLastRead(): number {
  const getLayout = useRpc(layoutGetRpc);
  useEffect(() => {
    if (readLoaded) return;
    readLoaded = true;
    getLayout({})
      .then((out) => setLastRead(out.lastRead ?? 0))
      .catch(() => undefined);
  }, [getLayout]);
  return useSyncExternalStore(subscribeRead, () => lastRead, () => lastRead);
}

/** Marks the room read up to `at` and saves it (debounced). */
function useMarkRead(): (at: number) => void {
  const save = useRpc(layoutSetRpc);
  return useCallback(
    (at: number) => {
      if (at <= lastRead) return;
      setLastRead(at);
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        save({ lastRead }).catch(() => undefined);
      }, SAVE_DELAY_MS);
    },
    [save],
  );
}

const unreadCache = new Map<AgentId, { activity: number; times: readonly number[] }>();

/** Messages newer than the last read time, for the sidebar badge. Tail reads only for agents active
 * since then, and only when their activity time changes (at most once per 60s poll). */
export function useUnreadCount(): number {
  const paseo = usePaseo();
  const agents = useChatAgents();
  const read = useLastRead();
  const [, bump] = useState(0);
  useEffect(() => {
    let alive = true;
    for (const a of agents) {
      if (a.activity <= read) continue;
      const cached = unreadCache.get(a.id);
      if (cached && cached.activity === a.activity) continue;
      unreadCache.set(a.id, { activity: a.activity, times: cached?.times ?? [] });
      paseo.agents
        .ref(a.id)
        .timeline.refetch({ direction: "tail", limit: 40, projection: "projected" })
        .then((page) => {
          const times: number[] = [];
          for (const e of page.entries) {
            const t = e.item.type;
            if ((t === "user_message" || t === "assistant_message") && e.item.text.trim() && !isSilentAck(e.item.text)) {
              const at = Date.parse(e.timestamp);
              if (!Number.isNaN(at)) times.push(at);
            }
          }
          unreadCache.set(a.id, { activity: a.activity, times });
          if (alive) bump((n) => n + 1);
        })
        .catch(() => unreadCache.delete(a.id));
    }
    return () => {
      alive = false;
    };
  }, [agents, read, paseo]);
  let count = 0;
  for (const a of agents) {
    if (a.activity <= read) continue;
    for (const t of unreadCache.get(a.id)?.times ?? []) if (t > read) count += 1;
  }
  return count;
}

// Live parent links (parentAgentId) and lead agent ids from the client store. The wire list
// above carries only the paseo.parent-agent-id label, so this fills the gap.
function useLinks(): { parentOf: IdMap; leads: IdSet } {
  const groups = useAgents({
    where: (a) => a.parentAgentId != null,
    groupBy: (a) => a.parentAgentId ?? "",
  });
  const leadRefs = useAgents({ where: (a) => inferRole(a.provider, a.model).kind === "lead" });
  return useMemo(() => {
    const parentOf = new Map<string, string>();
    for (const g of groups) for (const ref of g.items) parentOf.set(ref.id, g.key);
    return { parentOf, leads: new Set(leadRefs.map((r) => r.id)) };
  }, [groups, leadRefs]);
}

function sameAgents(a: AgentList, b: AgentList): Flag {
  return (
    a.length === b.length &&
    a.every(
      (x, i) =>
        x.id === b[i].id &&
        x.title === b[i].title &&
        x.parentId === b[i].parentId &&
        x.activity === b[i].activity,
    )
  );
}

// All agents' messages merged by time.
function useMessages(agents: AgentList): MsgList {
  const feeds = useFeeds(agents.map((a) => a.id).join(","));
  return useMemo(() => {
    const all: Msg[] = [];
    for (const feed of feeds.values()) all.push(...feed.msgs);
    return all.sort((a, b) => a.at - b.at || a.seq - b.seq);
  }, [feeds]);
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
function dayLabel(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})`;
}

interface RowProps {
  msg: Msg;
  agent: ChatAgent;
  parent: ChatAgent | null;
  parentIsLead: Flag;
  isCoordinator: Flag;
  parentIsCoordinator: Flag;
  /** Talks directly to the owner (no parent). */
  owner: Flag;
  theme: Theme;
  live: Flag;
  openAgent: OpenAgent;
}

const AVATAR = 36;
const BUBBLE = { paddingHorizontal: 13, paddingVertical: 10, borderRadius: 11 } as const;

function stageOfTitle(title: string): Stage | undefined {
  const t = title.toLowerCase();
  return MERGE_WORDS.some((w) => t.includes(w)) ? "merge" : undefined;
}

/** Face of a listed agent, following its live status. */
function AgentFace({
  id,
  char,
  role,
  color,
  live,
  isCoordinator = false,
}: {
  id: string;
  char: FaceChar;
  role: RoleRule;
  color: string;
  live: Flag;
  isCoordinator?: Flag;
}) {
  const status = useAgent(id, (a) => boardStatus(a)) ?? "idle";
  return (
    <Face
      char={char}
      status={status}
      size={AVATAR}
      color={color}
      icon={roleIcon(role, undefined, isCoordinator)}
      seed={id}
      live={live}
    />
  );
}

/** Muted model + session title under a name row, with a link that opens the agent. */
function Detail({ agent, theme, openAgent, align }: { agent: ChatAgent; theme: Theme; openAgent: OpenAgent; align: "flex-start" | "flex-end" }) {
  const ref = useAgents({ where: (a) => a.id === agent.id })[0];
  const c = theme.colors;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, maxWidth: "100%", alignSelf: align }}>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 11 }}>
        {[agent.model, agent.title].filter(Boolean).join(" · ") || "정보 없음"}
      </Text>
      {openAgent && ref ? (
        <Pressable accessibilityRole="link" onPress={() => openAgent(ref)} hitSlop={6}>
          <Text style={{ color: c.accent, fontSize: 11, fontWeight: "600" }}>열기</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Name row: "역할 · 캐릭터"; press toggles the detail line (which has the 열기 link). */
function NameRow({
  name,
  color,
  agent,
  theme,
  openAgent,
  align,
  note,
}: {
  name: string;
  color: string;
  agent: ChatAgent;
  theme: Theme;
  openAgent: OpenAgent;
  align: "flex-start" | "flex-end";
  note?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 3, alignItems: align, maxWidth: "100%" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${open ? "정보 숨기기" : "정보 보기"}`}
        onPress={() => setOpen((v) => !v)}
        hitSlop={4}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" }}
      >
        <Text numberOfLines={1} style={{ flexShrink: 1, color, fontSize: 13, fontWeight: "700" }}>
          {name}
        </Text>
        {note ? (
          <Text numberOfLines={1} style={{ flexShrink: 2, color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {note}
          </Text>
        ) : null}
      </Pressable>
      {open ? <Detail agent={agent} theme={theme} openAgent={openAgent} align={align} /> : null}
    </View>
  );
}

const MessageRow = memo(function MessageRow({
  msg,
  agent,
  parent,
  parentIsLead,
  isCoordinator,
  parentIsCoordinator,
  owner,
  theme,
  live,
  openAgent,
}: RowProps) {
  const c = theme.colors;
  const acc = accents(theme);
  const time = (
    <Text style={{ color: c.foregroundMuted, fontSize: 10, marginBottom: 2 }}>{hhmm(msg.at)}</Text>
  );
  const stage = stageOfTitle(agent.title);
  const char = faceOf(agent.role, owner, stage);
  const name = personaName(agent.role, char, stage, isCoordinator);
  const edge = isCoordinator ? c.accent : charEdge(char);

  if (msg.kind === "assistant") {
    const color = isCoordinator ? c.accent : roleColor(agent.role, theme);
    return (
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, paddingRight: 22 }}>
        <AgentFace id={agent.id} char={char} role={agent.role} color={edge} live={live} isCoordinator={isCoordinator} />
        <View style={{ flex: 1, minWidth: 0, alignItems: "flex-start", gap: 5 }}>
          <NameRow name={name} color={color} agent={agent} theme={theme} openAgent={openAgent} align="flex-start" />
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 5, maxWidth: "100%" }}>
            <View
              style={{
                ...BUBBLE,
                paddingLeft: 14,
                flexShrink: 1,
                borderTopLeftRadius: 3,
                backgroundColor: isCoordinator ? c.surface2 : acc.slate,
                borderWidth: 1,
                borderColor: isCoordinator ? `${c.accent}55` : c.border,
                overflow: "hidden",
              }}
            >
              <View
                pointerEvents="none"
                style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 3, backgroundColor: edge }}
              />
              <Body text={msg.text} color={c.foreground} theme={theme} />
            </View>
            {time}
          </View>
        </View>
      </View>
    );
  }

  if (owner || parentIsLead || parentIsCoordinator) {
    const master = owner;
    const parentChar: FaceChar = parent ? faceOf(parent.role) : "lead";
    const parentEdge = parentIsCoordinator ? c.accent : charEdge(parentChar);
    const heading = master
      ? MASTER_NAME
      : personaName(parent?.role ?? agent.role, parentChar, undefined, parentIsCoordinator);
    const bg = master ? acc.masterFill : c.surface1;
    const fg = master ? acc.masterText : c.foreground;
    const borderCol = master ? acc.masterEdge : `${parentEdge}66`;
    const who = master || !parent ? null : parent;
    return (
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, paddingLeft: 22 }}>
        <View style={{ flex: 1, minWidth: 0, alignItems: "flex-end", gap: 5 }}>
          {who ? (
            <NameRow
              name={heading}
              color={parentEdge}
              agent={who}
              theme={theme}
              openAgent={openAgent}
              align="flex-end"
              note={`→ ${charName(char)}`}
            />
          ) : master ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <MasterLabel seed={msg.key} color={acc.masterLabel} gold={c.accent} />
              <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11 }}>
                → {charName(char)}
              </Text>
            </View>
          ) : (
            <Text style={{ color: parentEdge, fontSize: 12, fontWeight: "700" }}>{`${heading} → ${charName(char)}`}</Text>
          )}
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 5, maxWidth: "100%" }}>
            {time}
            <View
              style={{
                ...BUBBLE,
                flexShrink: 1,
                borderTopRightRadius: 3,
                backgroundColor: bg,
                borderWidth: 1,
                borderColor: borderCol,
                overflow: "hidden",
              }}
            >
              <Body text={msg.text} color={fg} theme={theme} />
            </View>
          </View>
        </View>
        {master ? (
          <Face char="owner" status="idle" size={AVATAR} color={acc.masterEdge} icon={MASTER_ICON} />
        ) : agent.parentId ? (
          <AgentFace
            id={agent.parentId}
            char={parentChar}
            role={parent?.role ?? agent.role}
            color={parentEdge}
            live={false}
            isCoordinator={parentIsCoordinator}
          />
        ) : null}
      </View>
    );
  }

  return (
    <View style={{ alignItems: "flex-start", gap: 5, paddingRight: 22, opacity: 0.85 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 5, maxWidth: "100%" }}>
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 11 }}>
          → {name}
        </Text>
        {time}
      </View>
      <View style={{ paddingLeft: 10, borderLeftWidth: 1.5, borderLeftColor: c.border }}>
        <Body text={msg.text} color={c.foregroundMuted} theme={theme} />
      </View>
    </View>
  );
});

function DateSeparator({ at, theme }: { at: number; theme: Theme }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginVertical: 4 }}>
      <View style={{ flex: 1, height: 1, backgroundColor: theme.colors.border }} />
      <View
        style={{
          paddingHorizontal: 9,
          paddingVertical: 2,
          borderRadius: 999,
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
        }}
      >
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{dayLabel(at)}</Text>
      </View>
      <View style={{ flex: 1, height: 1, backgroundColor: theme.colors.border }} />
    </View>
  );
}

export function ChatRoom({
  theme,
  layout,
  onBack,
  onCollapse,
  openAgent = null,
}: Pick<PluginHostProps, "theme" | "layout"> & {
  onBack?: () => void;
  onCollapse?: () => void;
  openAgent?: OpenAgent;
}) {
  const agents = useChatAgents();
  const messages = useMessages(agents);
  const coordinatorId = useCoordinatorId();
  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const links = useLinks();
  const scroll = useRef<ScrollRef>(null);
  const atBottom = useRef(true);
  const seenCount = useRef(0);
  const [unseen, setUnseen] = useState(0);
  const [filter, setFilter] = useState<"all" | "lead" | FaceChar>("all");
  const c = theme.colors;
  const pad = layout.compact ? 8 : 12;
  const markRead = useMarkRead();
  useLastRead();
  const newest = messages.length ? messages[messages.length - 1].at : 0;
  // The room is open: everything shown counts as read.
  useEffect(() => {
    markRead(Math.max(Date.now(), newest));
  }, [markRead, newest]);

  const jump = useCallback(() => {
    atBottom.current = true;
    setUnseen(0);
    scroll.current?.scrollToEnd({ animated: true });
  }, []);

  useEffect(() => {
    const added = messages.length - seenCount.current;
    seenCount.current = messages.length;
    if (added > 0 && !atBottom.current) setUnseen((n) => n + added);
  }, [messages.length]);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const bottom = contentSize.height - contentOffset.y - layoutMeasurement.height < 40;
    atBottom.current = bottom;
    if (bottom) setUnseen(0);
  }, []);

  const parentIsLead = (parentId: string | null): Flag => {
    if (!parentId) return false;
    const listed = byId.get(parentId);
    return listed ? listed.role.kind === "lead" : links.leads.has(parentId);
  };

  const lastKey = new Map<string, string>();
  for (const msg of messages) if (msg.kind === "assistant") lastKey.set(msg.agentId, msg.key);

  // Distinct characters currently present in the 48h message stream (newest speaker first).
  const activeChars = useMemo(() => {
    const latestAt = new Map<FaceChar, number>();
    for (const msg of messages) {
      const listed = byId.get(msg.agentId);
      if (!listed) continue;
      const ch = faceOf(listed.role, false, stageOfTitle(listed.title));
      const prev = latestAt.get(ch) ?? 0;
      if (msg.at > prev) latestAt.set(ch, msg.at);
    }
    return [...latestAt.entries()].sort((a, b) => b[1] - a[1]).map(([ch]) => ch);
  }, [messages, byId]);

  const activeFilter: "all" | "lead" | FaceChar =
    filter === "all" || filter === "lead" || activeChars.includes(filter) ? filter : "all";

  const rows: ReactNode[] = [];
  let lastDay = "";
  for (const msg of messages) {
    const listed = byId.get(msg.agentId);
    if (!listed) continue;
    const parentId = links.parentOf.get(listed.id) ?? listed.parentId;
    const agent = parentId === listed.parentId ? listed : { ...listed, parentId };
    const pLead = parentIsLead(agent.parentId);
    const isCoord = coordinatorId != null ? agent.id === coordinatorId : agent.role.kind === "lead" && !pLead;
    const pCoord = agent.parentId != null && coordinatorId != null && agent.parentId === coordinatorId;
    const isOwnerTalk = !agent.parentId || (isCoord && !pCoord && !pLead);
    const ch = faceOf(agent.role, isOwnerTalk, stageOfTitle(agent.title));
    if (activeFilter === "lead" && !(isCoord || isOwnerTalk || agent.role.kind === "lead")) continue;
    if (activeFilter !== "all" && activeFilter !== "lead" && ch !== activeFilter) continue;
    const day = dayKey(msg.at);
    if (day !== lastDay) {
      lastDay = day;
      rows.push(<DateSeparator key={`d-${day}`} at={msg.at} theme={theme} />);
    }
    rows.push(
      <MessageRow
        key={msg.key}
        msg={msg}
        agent={agent}
        parent={agent.parentId ? byId.get(agent.parentId) ?? null : null}
        parentIsLead={pLead}
        isCoordinator={isCoord}
        parentIsCoordinator={pCoord}
        owner={isOwnerTalk}
        theme={theme}
        live={lastKey.get(msg.agentId) === msg.key}
        openAgent={openAgent}
      />,
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: c.surface0 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: pad,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderBottomColor: c.border,
          backgroundColor: c.surface1,
        }}
      >
        {onBack ? (
          <Pressable accessibilityRole="button" accessibilityLabel="작업판으로" onPress={onBack} hitSlop={6}>
            <Text style={{ color: c.accent, fontSize: 12, fontWeight: "600" }}>← 작업판</Text>
          </Pressable>
        ) : null}
        <Text style={{ color: c.foreground, fontSize: 13, fontWeight: "700", flex: 1 }}>대화방</Text>
        <View
          style={{
            paddingHorizontal: 7,
            paddingVertical: 2,
            borderRadius: 999,
            backgroundColor: c.surface0,
            borderWidth: 1,
            borderColor: c.border,
          }}
        >
          <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
            에이전트 {agents.length} · 48h
          </Text>
        </View>
        {onCollapse ? (
          <Pressable accessibilityRole="button" accessibilityLabel="대화방 접기" onPress={onCollapse} hitSlop={8}>
            <Icon name="ChevronRight" size={16} color={c.foregroundMuted} />
          </Pressable>
        ) : null}
      </View>
      {activeChars.length > 1 ? (
        <View style={{ borderBottomWidth: 1, borderBottomColor: c.border, backgroundColor: c.surface0 }}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: pad, paddingVertical: 6, gap: 6, alignItems: "center" }}
          >
            {(
              [
                { id: "all" as const, label: "전체", dot: null },
                { id: "lead" as const, label: "오너·총괄", dot: c.accent },
                ...activeChars.map((ch) => ({ id: ch, label: charName(ch), dot: charEdge(ch) })),
              ] as const
            ).map((opt) => {
              const on = activeFilter === opt.id;
              const tone = opt.dot ?? c.accent;
              return (
                <Pressable
                  key={opt.id}
                  accessibilityRole="button"
                  accessibilityLabel={`${opt.label} 필터`}
                  onPress={() => setFilter(opt.id)}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 5,
                    paddingHorizontal: 9,
                    paddingVertical: 3,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: on ? tone : c.border,
                    backgroundColor: on ? `${tone}22` : pressed ? c.surface2 : c.surface1,
                  })}
                >
                  {opt.dot ? (
                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: opt.dot }} />
                  ) : null}
                  <Text style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: 11, fontWeight: on ? "700" : "500" }}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}
      <ScrollView
        ref={scroll}
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: pad, gap: 12 }}
        onScroll={onScroll}
        scrollEventThrottle={100}
        onContentSizeChange={() => {
          if (atBottom.current) scroll.current?.scrollToEnd({ animated: false });
        }}
      >
        {rows.length === 0 ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 12, textAlign: "center", marginTop: 24 }}>
            {agents.length === 0
              ? "최근 48시간 동안 활동한 에이전트가 없습니다"
              : activeFilter !== "all"
                ? "선택한 필터에 해당하는 대화가 없습니다"
                : "불러오는 중"}
          </Text>
        ) : (
          rows
        )}
      </ScrollView>
      {unseen > 0 ? (
        <Pressable
          accessibilityRole="button"
          onPress={jump}
          style={{
            position: "absolute",
            bottom: 12,
            alignSelf: "center",
            paddingHorizontal: 12,
            paddingVertical: 5,
            borderRadius: 14,
            backgroundColor: c.accent,
          }}
        >
          <Text style={{ color: c.accentForeground, fontSize: 12 }}>새 메시지 {unseen} ↓</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function MasterLabel({ color }: { seed?: string; color: string; gold?: string }) {
  return <Text style={{ color, fontSize: 13, fontWeight: "700" }}>{MASTER_NAME}</Text>;
}
