import {
  type AgentRef,
  type PluginHostProps,
  useAgent,
  useAgents,
  usePaseo,
  useRpc,
} from "@getpaseo/plugin/client";
import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Animated, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { inferRole, shortModel } from "../shared/roles";
import { type BoardStatus, STATUS_LABEL, formatElapsed, statusColor } from "./format";
import { type AgentLike, isTaskAgent, liveStatus, stripKey } from "./tasks";
import {
  Badge,
  GOLD,
  MAX_CONTENT,
  NARROW,
  type Sizes,
  WIDE,
  WIDE_MIN,
  charEdge,
  isDark,
  roleIcon,
} from "./look";
import { Face, charName, faceOf, roleWord } from "./faces";
import { type FeedMap, MAX_FEEDS, hhmm, stripMarkdown, useFeeds } from "./feed";
import { UsageHeader } from "./usage";
import { type FlowInput, type FlowNode, buildFlowTree } from "./flowtree";
import { workorderRpc } from "../shared/workorder";
import { coordinatorRpc, todayRpc } from "../shared/today";

const TURN_POLL_MS = 20_000;
const COORD_POLL_MS = 15_000;
const WORK_POLL_MS = 5 * 60 * 1000;
const FEED_WINDOW_MS = 3 * 3600 * 1000;
const FLOW_RECENT_MS = 30 * 60 * 1000;
const MAX_FLOW_WORKERS = 40;
const FLOW_GAP = 12;
const FLOW_LEAF_W = 228;
const MAX_SUBS = 4;
const LINE = 1.5;
const PARENT_LABEL = "paseo.parent-agent-id";
const KEY_ONLY = /^\s*\[([^\]]{1,24})\]/;
const FLOW_FABLE = /fable/i;
const LEAD_TITLE = /orchestrator|총괄/i;
const PHASE_ORDER = ["P0", "P1", "P2", "P3", "P4"] as const;
const TABULAR = { fontVariant: ["tabular-nums" as const] };

type Theme = PluginHostProps["theme"];
export type OpenAgent = ((ref: AgentRef) => void) | null;
type AgentIdStr = string;
type IdSet = ReadonlySet<AgentIdStr>;
type LeadLike = AgentLike & { parentAgentId: string | null; labels: Readonly<Record<string, string>> };

interface BoardEnv {
  theme: Theme;
  size: Sizes;
  openAgent: OpenAgent;
  turnStarts: ReadonlyMap<string, number>;
  now: number;
  feeds: FeedMap;
  coordinatorId: string | null;
}

const isRunning = (a: AgentLike) => a.status === "running" || a.status === "initializing";
const parentKey = (a: LeadLike): string => a.parentAgentId ?? a.labels[PARENT_LABEL] ?? "";
const isLead = (a: AgentLike) => inferRole(a.provider, a.model).kind === "lead";
const isFable = (a: { model: string | null }) => FLOW_FABLE.test(a.model ?? "");

function leadOrder(a: AgentLike, b: AgentLike): number {
  const rank = (x: AgentLike) =>
    (isRunning(x) ? 0 : 4) + (LEAD_TITLE.test(x.title ?? "") ? 0 : 2) + (x.status === "closed" ? 1 : 0);
  return rank(a) - rank(b) || Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt);
}

/** Shared live coordinator-ref holder ID (polled every 15s, shared by Board and ChatRoom). */
type CoordListener = () => void;
const coordListeners = new Set<CoordListener>();
let coordId: string | null = null;
let coordTimer: ReturnType<typeof setInterval> | null = null;

function subscribeCoord(l: CoordListener): () => void {
  coordListeners.add(l);
  return () => {
    coordListeners.delete(l);
    if (coordListeners.size === 0 && coordTimer) {
      clearInterval(coordTimer);
      coordTimer = null;
    }
  };
}

export function useCoordinatorId(): string | null {
  const read = useRpc(coordinatorRpc);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    let alive = true;
    const load = () => {
      readRef
        .current({})
        .then((out) => {
          if (!alive) return;
          if (out.agentId !== coordId) {
            coordId = out.agentId;
            for (const l of coordListeners) l();
          }
        })
        .catch(() => undefined);
    };
    load();
    if (!coordTimer) {
      coordTimer = setInterval(load, COORD_POLL_MS);
    }
    return () => {
      alive = false;
    };
  }, []);
  return useSyncExternalStore(subscribeCoord, () => coordId, () => coordId);
}

const Env = createContext<BoardEnv | null>(null);
function useEnv(): BoardEnv {
  const env = useContext(Env);
  if (!env) throw new Error("agent-board env missing");
  return env;
}

function useTurnStarts(anyRunning: boolean): ReadonlyMap<string, number> {
  const paseo = usePaseo();
  const [starts, setStarts] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    if (!anyRunning) {
      setStarts(new Map());
      return;
    }
    let alive = true;
    const load = async () => {
      try {
        const result = await paseo.agents.list({
          filter: { statuses: ["running", "initializing"] },
        });
        if (!alive) return;
        const next = new Map<string, number>();
        for (const entry of result.entries) {
          const started = entry.agent.activeTurn?.startedAt;
          const t = started ? Date.parse(started) : NaN;
          if (!Number.isNaN(t)) next.set(entry.agent.id, t);
        }
        setStarts(next);
      } catch {
        // Keep previous map.
      }
    };
    void load();
    const timer = setInterval(() => void load(), TURN_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [paseo, anyRunning]);
  return starts;
}

function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

export function Pulse({ children, active, fill }: { children: ReactNode; active: boolean; fill?: boolean }) {
  const value = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!active) {
      value.setValue(1);
      return;
    }
    const native = Platform.OS !== "web";
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(value, { toValue: 0.35, duration: 850, useNativeDriver: native }),
        Animated.timing(value, { toValue: 1, duration: 850, useNativeDriver: native }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [active, value]);
  return (
    <Animated.View
      pointerEvents={fill ? "none" : undefined}
      style={fill ? { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity: value } : { opacity: value }}
    >
      {children}
    </Animated.View>
  );
}

function StatusDot({ status, color, size }: { status: BoardStatus; color: string; size: number }) {
  return (
    <Pulse active={status === "running" || status === "permission"}>
      <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />
    </Pulse>
  );
}

type AgentView = {
  id: string;
  title: string | null;
  provider: string;
  model: string | null;
  status: AgentLike["status"];
  attentionReason: AgentLike["attentionReason"];
  requiresAttention: AgentLike["requiresAttention"];
  lastActivityAt: string;
  backgroundWork: { count: number };
  parent: string | null;
};

function useAgentView(reference: AgentRef): AgentView | null {
  return useAgent(reference, (a) => ({
    id: a.id,
    title: a.title,
    provider: a.provider,
    model: a.model,
    status: a.status,
    attentionReason: a.attentionReason,
    requiresAttention: a.requiresAttention,
    lastActivityAt: a.lastActivityAt,
    backgroundWork: a.backgroundWork,
    parent: a.parentAgentId ?? a.labels[PARENT_LABEL] ?? null,
  }));
}

function Placeholder({ label, text, icon }: { label: string; text: string; icon: string }) {
  const { theme, size } = useEnv();
  return (
    <View
      style={{
        flex: 1,
        minWidth: 0,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        padding: size.pad,
        borderRadius: 10,
        borderWidth: 1,
        borderStyle: "dashed",
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <Badge icon={icon} color={theme.colors.foregroundMuted} size={size.badge} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: size.label }}>
          {label}
        </Text>
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: size.title }}>
          {text}
        </Text>
      </View>
    </View>
  );
}

interface FlowColors {
  line: string;
  gold: string;
  goldTint: string;
  panel: string;
}

function flowColors(theme: Theme): FlowColors {
  const c = theme.colors;
  const dark = isDark(theme);
  return {
    line: dark ? "#384664" : c.border,
    gold: c.accent,
    goldTint: dark ? "#1c1810" : c.surface2,
    panel: dark ? "#0f1524" : c.surface1,
  };
}

/** Clean geometric vertical connector with a tiny centered junction node (no misaligned text triangles). */
function VLine({
  height,
  node,
  dashed,
  glow,
  perm,
}: {
  height: number;
  node?: boolean;
  dashed?: boolean;
  glow?: boolean;
  perm?: boolean;
}) {
  const { theme } = useEnv();
  const f = flowColors(theme);
  const lit = perm ? theme.colors.statusDanger : glow ? f.gold : null;
  const stroke = lit ?? f.line;
  const dashes = dashed ? Math.max(2, Math.floor(height / 7)) : 0;
  return (
    <View style={{ alignItems: "center" }}>
      {dashed ? (
        <View style={{ gap: 3, alignItems: "center", paddingVertical: 1 }}>
          {Array.from({ length: dashes }, (_, i) => (
            <View key={i} style={{ width: LINE, height: 4, borderRadius: 1, backgroundColor: stroke }} />
          ))}
        </View>
      ) : (
        <View style={{ width: LINE, height, backgroundColor: stroke }} />
      )}
      {node ? (
        <View
          style={{
            width: 5,
            height: 5,
            borderRadius: 2.5,
            backgroundColor: stroke,
            marginTop: -2,
            marginBottom: -1,
          }}
        />
      ) : null}
    </View>
  );
}

/** Refined agent card for FlowDiagram: calm palette, clear role/slot/model hierarchy, zero noise. */
function FlowBox({
  reference,
  kind,
  dimmed,
}: {
  reference: AgentRef;
  kind: "lead" | "worker" | "auditor" | "expert";
  dimmed?: boolean;
}) {
  const { theme, openAgent, feeds, size, turnStarts, now } = useEnv();
  const [open, setOpen] = useState(false);
  const agent = useAgentView(reference);
  if (!agent) return null;

  const c = theme.colors;
  const f = flowColors(theme);
  const status = liveStatus(agent, now);
  const sColor = statusColor(status, theme);
  const key = KEY_ONLY.exec(agent.title ?? "")?.[1]?.trim();
  const title = stripKey(agent.title) || "제목 없음";
  const started = turnStarts.get(agent.id);
  const elapsed = status === "running" && started != null ? formatElapsed(now - started) : null;
  const feed = feeds.get(agent.id);
  const lastReply = feed ? [...feed.msgs].reverse().find((m) => m.kind === "assistant") : undefined;
  const lastOrder = feed ? [...feed.msgs].reverse().find((m) => m.kind === "user") : undefined;
  const replyText = lastReply ? stripMarkdown(lastReply.text).replace(/\s+/g, " ").trim() : null;
  const liveActivity = feed?.activity ? feed.activity.replace(/\s+/g, " ").trim() : null;

  const role = inferRole(agent.provider, agent.model);
  const isCoord = kind === "lead";
  const char = faceOf(role);
  const accent = isCoord ? f.gold : charEdge(char);
  const rWord = roleWord(role, undefined, isCoord);
  const cName = charName(char);
  const modelTag = shortModel(agent.model);
  const faceSize = isCoord ? 40 : 30;
  const waiting = status === "permission";
  const errored = status === "error";
  const running = status === "running";

  const statusText =
    waiting
      ? "허락 대기"
      : errored
        ? "오류"
        : running
          ? liveActivity === "생각 중"
            ? elapsed
              ? `생각 중 ${elapsed}`
              : "생각 중"
            : elapsed
              ? `작업 중 ${elapsed}`
              : "작업 중"
          : STATUS_LABEL[status];

  const borderColor = waiting || errored ? c.statusDanger : isCoord ? f.gold : running ? `${accent}aa` : c.border;
  const bg = isCoord ? f.goldTint : c.surface1;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${rWord} ${cName} ${title} ${statusText} ${open ? "접기" : "펼치기"}`}
      onPress={() => setOpen((v) => !v)}
      style={({ pressed }) => ({
        alignSelf: "stretch",
        minWidth: 0,
        borderRadius: 11,
        borderWidth: isCoord || waiting || errored ? 1.5 : 1,
        borderColor,
        borderStyle: kind === "auditor" ? "dashed" : "solid",
        backgroundColor: pressed ? c.surface2 : bg,
        opacity: dimmed ? 0.55 : status === "done" ? 0.72 : 1,
        overflow: "hidden",
      })}
    >
      {/* Left accent stripe */}
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: isCoord ? 4 : 3,
          backgroundColor: waiting || errored ? c.statusDanger : accent,
        }}
      />

      <View style={{ paddingLeft: isCoord ? 14 : 12, paddingRight: 11, paddingVertical: isCoord ? 11 : 9, gap: 7 }}>
        {/* Header Row: Face + Role/Model/Name + Status Pill */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 9, minWidth: 0 }}>
          <Face
            char={char}
            status={status}
            size={faceSize}
            color={accent}
            icon={roleIcon(role, undefined, isCoord)}
            seed={agent.id}
          />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexWrap: "nowrap", minWidth: 0 }}>
              <View
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 1,
                  borderRadius: 4,
                  backgroundColor: `${accent}24`,
                }}
              >
                <Text numberOfLines={1} style={{ color: accent, fontSize: 10, fontWeight: "700" }}>
                  {rWord}
                </Text>
              </View>
              {modelTag ? (
                <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 10, fontWeight: "600" }}>
                  {modelTag}
                </Text>
              ) : null}
            </View>
            <Text
              numberOfLines={1}
              style={{
                color: isCoord ? f.gold : c.foreground,
                fontSize: isCoord ? size.title : size.label + 1,
                fontWeight: "700",
              }}
            >
              {cName}
            </Text>
          </View>

          {/* Compact Status Pill + 1-click Quick Open */}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 7,
                paddingVertical: 3,
                borderRadius: 999,
                backgroundColor:
                  waiting || errored
                    ? `${c.statusDanger}22`
                    : running
                      ? `${f.gold}1f`
                      : c.surface0,
                borderWidth: 1,
                borderColor:
                  waiting || errored
                    ? `${c.statusDanger}66`
                    : running
                      ? `${f.gold}55`
                      : c.border,
              }}
            >
              <StatusDot status={status} color={waiting || errored ? c.statusDanger : sColor} size={6} />
              <Text
                numberOfLines={1}
                style={{
                  ...TABULAR,
                  color: waiting || errored ? c.statusDanger : running ? f.gold : c.foregroundMuted,
                  fontSize: 10,
                  fontWeight: "700",
                }}
              >
                {statusText}
              </Text>
            </View>
            {openAgent ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${cName} 대화 바로 열기`}
                onPress={(e) => {
                  e.stopPropagation();
                  openAgent(reference);
                }}
                hitSlop={6}
                style={({ pressed }) => ({
                  width: 24,
                  height: 24,
                  borderRadius: 6,
                  alignItems: "center",
                  justifyContent: "center",
                  borderWidth: 1,
                  borderColor: pressed ? f.gold : c.border,
                  backgroundColor: pressed ? `${f.gold}24` : c.surface0,
                })}
              >
                <Icon name="MessagesSquare" size={12} color={isCoord ? f.gold : c.foregroundMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Task Key + Title */}
        {!isCoord || title !== "제목 없음" ? (
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, minWidth: 0 }}>
            {key ? (
              <View
                style={{
                  paddingHorizontal: 5,
                  paddingVertical: 1,
                  borderRadius: 4,
                  backgroundColor: c.surface2,
                  borderWidth: 1,
                  borderColor: c.border,
                  marginTop: 1,
                }}
              >
                <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 10, fontWeight: "700" }}>
                  {key}
                </Text>
              </View>
            ) : null}
            <Text
              numberOfLines={open ? 4 : 2}
              style={{
                flex: 1,
                minWidth: 0,
                color: isCoord ? c.foregroundMuted : c.foreground,
                fontSize: size.small,
                lineHeight: Math.round(size.small * 1.4),
              }}
            >
              {title}
            </Text>
          </View>
        ) : null}

        {/* Live Activity or Root Coordinator Preview */}
        {liveActivity || (isCoord && replyText && !open) ? (
          <View
            style={{
              paddingHorizontal: 8,
              paddingVertical: 5,
              borderRadius: 6,
              backgroundColor: c.surface0,
              borderWidth: 1,
              borderColor: liveActivity ? `${f.gold}40` : c.border,
            }}
          >
            <Text
              numberOfLines={isCoord && !liveActivity ? 2 : 1}
              style={{
                color: liveActivity ? f.gold : c.foregroundMuted,
                fontSize: 11,
                lineHeight: 16,
              }}
            >
              {liveActivity ? `지금 · ${liveActivity}` : replyText}
            </Text>
          </View>
        ) : null}

        {/* Expanded Details */}
        {open ? (
          <View style={{ gap: 7, paddingTop: 7, borderTopWidth: 1, borderTopColor: c.border }}>
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 10 }}>
              실행 모델 · {[agent.provider, agent.model].filter(Boolean).join(" / ")}
            </Text>
            {lastOrder ? (
              <Text numberOfLines={3} style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                지시 {hhmm(lastOrder.at)} · {stripMarkdown(lastOrder.text).replace(/\s+/g, " ")}
              </Text>
            ) : null}
            {replyText && lastReply ? (
              <Text numberOfLines={5} style={{ color: c.foreground, fontSize: 12, lineHeight: 18 }}>
                보고 {hhmm(lastReply.at)} · {replyText}
              </Text>
            ) : (
              <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>아직 보고 없음</Text>
            )}
            {openAgent ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${cName} 대화 열기`}
                onPress={() => openAgent(reference)}
                hitSlop={6}
                style={({ pressed }) => ({
                  alignSelf: "flex-end",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: `${f.gold}70`,
                  backgroundColor: pressed ? c.surface2 : `${f.gold}1c`,
                })}
              >
                <Icon name="MessagesSquare" size={13} color={f.gold} />
                <Text style={{ color: f.gold, fontSize: 11, fontWeight: "700" }}>대화 열기</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

/** In-process helper sub-agents (sub_agent tool calls): compact stacked chips beneath the parent card. */
function SubRow({ agentId }: { agentId: string }) {
  const { theme, feeds } = useEnv();
  const f = flowColors(theme);
  const c = theme.colors;
  const all = feeds.get(agentId)?.subs ?? [];
  if (all.length === 0) return null;
  const ordered = [...all.filter((s) => s.running), ...all.filter((s) => !s.running).reverse()];
  const shown = ordered.slice(0, MAX_SUBS);
  const hidden = ordered.length - shown.length;
  return (
    <View style={{ alignItems: "stretch", minWidth: 0, paddingHorizontal: 6 }}>
      <VLine height={8} glow={shown.some((s) => s.running)} />
      <View
        style={{
          gap: 4,
          padding: 6,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: c.border,
          backgroundColor: c.surface0,
        }}
      >
        {shown.map((s) => (
          <View
            key={s.id}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 6,
              paddingVertical: 3,
              borderRadius: 5,
              backgroundColor: c.surface1,
              opacity: s.running ? 1 : 0.65,
            }}
          >
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: s.failed ? c.statusDanger : s.running ? f.gold : c.statusSuccess,
              }}
            />
            <Text numberOfLines={1} style={{ color: s.running ? f.gold : c.foregroundMuted, fontSize: 10, fontWeight: "700" }}>
              {s.kind}
            </Text>
            {s.label ? (
              <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 10 }}>
                {s.label}
              </Text>
            ) : (
              <View style={{ flex: 1 }} />
            )}
            <Text style={{ color: s.failed ? c.statusDanger : s.running ? f.gold : c.foregroundMuted, fontSize: 10 }}>
              {s.failed ? "실패" : s.running ? "실행" : "완료"}
            </Text>
          </View>
        ))}
        {hidden > 0 ? (
          <Text style={{ color: c.foregroundMuted, fontSize: 10, textAlign: "center" }}>외 {hidden}개</Text>
        ) : null}
      </View>
    </View>
  );
}

const leafCount = (n: FlowNode): number => (n.children.length === 0 ? 1 : n.children.reduce((t, k) => t + leafCount(k), 0));

interface FlowCtx {
  refs: ReadonlyMap<string, AgentRef>;
  experts: IdSet;
  compact: boolean;
}

function FlowSubtree({ node, ctx, root }: { node: FlowNode; ctx: FlowCtx; root?: AgentRef }) {
  const { theme } = useEnv();
  const f = flowColors(theme);
  const c = theme.colors;
  const reference = root ?? ctx.refs.get(node.id);
  const kind = root ? "lead" : node.auditor ? "auditor" : ctx.experts.has(node.id) ? "expert" : "worker";
  const n = node.children.length;
  const more =
    node.hidden > 0 ? (
      <Text style={{ color: c.foregroundMuted, fontSize: 11, textAlign: "center", paddingTop: 6 }}>
        외 {node.hidden}명
      </Text>
    ) : null;
  const boxInner = reference ? <FlowBox reference={reference} kind={kind} dimmed={node.dimmed} /> : null;
  const subRow = reference ? <SubRow agentId={reference.id} /> : null;
  const box = root ? (
    <View style={{ alignSelf: "center", width: "100%", maxWidth: 480 }}>{boxInner}</View>
  ) : (
    boxInner
  );
  if (n === 0) {
    return (
      <View style={{ alignItems: "stretch", minWidth: 0 }}>
        {box}
        {subRow}
        {more}
      </View>
    );
  }
  return (
    <View style={{ alignItems: "stretch", minWidth: 0 }}>
      {box}
      {subRow}
      <VLine height={14} glow={node.glow} perm={node.perm} />
      <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "center", gap: FLOW_GAP }}>
        {node.children.map((child, i) => (
          <View
            key={child.id}
            style={n === 1 ? { flex: 1, minWidth: 0, maxWidth: 340, alignSelf: "center" } : { flex: 1, minWidth: 0 }}
          >
            <View style={{ flexDirection: "row", height: LINE }}>
              <View
                style={{
                  flex: 1,
                  backgroundColor: i === 0 ? "transparent" : f.line,
                  marginLeft: i === 0 ? 0 : -FLOW_GAP / 2,
                }}
              />
              <View
                style={{
                  flex: 1,
                  backgroundColor: i === n - 1 ? "transparent" : f.line,
                  marginRight: i === n - 1 ? 0 : -FLOW_GAP / 2,
                }}
              />
            </View>
            <VLine
              height={child.auditor ? 18 : 14}
              node={!child.auditor}
              dashed={child.auditor}
              glow={child.glow && !child.auditor}
              perm={child.perm && !child.auditor}
            />
            <FlowSubtree node={child} ctx={ctx} />
          </View>
        ))}
      </View>
      {more}
    </View>
  );
}

type WorkTask = { id: string; name: string; status: string; owner: string };
type PhaseSummary = {
  key: string;
  remaining: number;
  activeCount: number;
  blockedCount: number;
  active: { id: string; name: string } | null;
  tasks: readonly WorkTask[];
};

function useStrip<T>(read: () => Promise<T>): T | null {
  const [value, setValue] = useState<T | null>(null);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const v = await readRef.current();
        if (alive) setValue(v);
      } catch {
        // Keep previous value.
      }
    };
    void load();
    const timer = setInterval(() => void load(), WORK_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return value;
}

function taskStatusTone(status: string, theme: Theme): string {
  if (status === "진행") return theme.colors.accent;
  if (status === "막힘") return theme.colors.statusDanger;
  if (status === "검증 대기") return theme.colors.statusWarning;
  return theme.colors.foregroundMuted;
}

/** Interactive P0 → P4 progress stepper: shows ALL parallel active phases & expands each phase's task queue on press. */
function WorkStrip({ compact }: { compact: boolean }) {
  const { theme, size } = useEnv();
  const c = theme.colors;
  const read = useRpc(workorderRpc);
  const data = useStrip(() => read({}));
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  if (!data || !data.ok || data.phases.length === 0) return null;

  const byKey = new Map<string, PhaseSummary>(data.phases.map((p) => [p.key, p]));
  const phases = PHASE_ORDER.map(
    (k) => byKey.get(k) ?? { key: k, remaining: 0, activeCount: 0, blockedCount: 0, active: null, tasks: [] },
  );
  const totalRemaining = phases.reduce((sum, p) => sum + p.remaining, 0);
  const allActive = phases.flatMap((p) =>
    p.tasks.filter((t) => t.status === "진행").map((t) => ({ phase: p.key, task: t })),
  );
  const selectedPhase = selectedKey ? phases.find((p) => p.key === selectedKey) ?? null : null;

  return (
    <View
      style={{
        gap: 10,
        padding: size.pad,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ color: c.foreground, fontSize: size.label, fontWeight: "700" }}>개편 진행도</Text>
          {size.wide ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>
              {selectedPhase ? `${selectedPhase.key} 목록 열림 · 다시 클릭해 접기` : "단계 클릭 시 작업 목록"}
            </Text>
          ) : null}
        </View>
        <Text style={{ ...TABULAR, color: c.foregroundMuted, fontSize: 11 }}>
          {totalRemaining === 0
            ? "전체 완료"
            : `진행 ${allActive.length}건 · 잔여 ${totalRemaining}건`}
        </Text>
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: compact ? 4 : 6 }}>
        {phases.map((p, i) => {
          const done = p.remaining === 0;
          const hasActive = p.activeCount > 0;
          const isSelected = selectedKey === p.key;
          return (
            <View key={p.key} style={{ flex: 1, flexDirection: "row", alignItems: "center", minWidth: 0 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${p.key} ${done ? "완료" : `잔여 ${p.remaining}건, 진행 ${p.activeCount}건`}`}
                onPress={() => setSelectedKey((prev) => (prev === p.key ? null : p.key))}
                style={({ pressed }) => ({
                  flex: 1,
                  minWidth: 0,
                  paddingHorizontal: compact ? 6 : 10,
                  paddingVertical: compact ? 6 : 8,
                  borderRadius: 9,
                  borderWidth: isSelected || hasActive ? 1.5 : 1,
                  borderColor: isSelected
                    ? c.accent
                    : done
                      ? `${c.statusSuccess}66`
                      : hasActive
                        ? `${c.accent}aa`
                        : c.border,
                  backgroundColor: pressed
                    ? c.surface2
                    : isSelected
                      ? `${c.accent}26`
                      : done
                        ? `${c.statusSuccess}16`
                        : hasActive
                          ? `${c.accent}16`
                          : c.surface0,
                  alignItems: "center",
                  gap: 2,
                })}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  {done ? (
                    <Icon name="Check" size={12} color={c.statusSuccess} />
                  ) : hasActive ? (
                    <Pulse active>
                      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent }} />
                    </Pulse>
                  ) : null}
                  <Text
                    numberOfLines={1}
                    style={{
                      color: done ? c.statusSuccess : hasActive || isSelected ? c.accent : c.foregroundMuted,
                      fontSize: compact ? 12 : 13,
                      fontWeight: "700",
                    }}
                  >
                    {p.key}
                  </Text>
                </View>
                <Text
                  numberOfLines={1}
                  style={{
                    ...TABULAR,
                    color: done ? c.statusSuccess : hasActive ? c.foreground : c.foregroundMuted,
                    fontSize: 11,
                  }}
                >
                  {done ? "완료" : hasActive ? `진행 ${p.activeCount}/${p.remaining}` : `${p.remaining}건`}
                </Text>
              </Pressable>
              {i < phases.length - 1 ? (
                <View
                  style={{
                    width: compact ? 6 : 14,
                    height: 1.5,
                    backgroundColor: done ? `${c.statusSuccess}80` : c.border,
                    marginLeft: compact ? 4 : 6,
                  }}
                />
              ) : null}
            </View>
          );
        })}
      </View>

      {/* Selected Phase Task Queue Drawer */}
      {selectedPhase ? (
        <View
          style={{
            gap: 6,
            padding: 10,
            borderRadius: 9,
            backgroundColor: c.surface0,
            borderWidth: 1,
            borderColor: `${c.accent}55`,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ color: c.accent, fontSize: 12, fontWeight: "700" }}>
              {selectedPhase.key} 작업 목록 ({selectedPhase.tasks.length}건)
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="작업 목록 접기"
              onPress={() => setSelectedKey(null)}
              hitSlop={6}
            >
              <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>접기</Text>
            </Pressable>
          </View>
          {selectedPhase.tasks.length === 0 ? (
            <Text style={{ color: c.statusSuccess, fontSize: 12 }}>모든 작업이 완료되어 비어 있습니다.</Text>
          ) : (
            selectedPhase.tasks.map((t) => {
              const tone = taskStatusTone(t.status, theme);
              return (
                <View
                  key={t.id}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 7,
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    borderRadius: 7,
                    backgroundColor: c.surface1,
                    borderWidth: 1,
                    borderColor: t.status === "진행" ? `${c.accent}44` : c.border,
                  }}
                >
                  <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: `${tone}22` }}>
                    <Text style={{ color: tone, fontSize: 10, fontWeight: "700" }}>{t.status}</Text>
                  </View>
                  <Text style={{ color: c.foreground, fontSize: 11, fontWeight: "700" }}>{t.id}</Text>
                  <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 11 }}>
                    {t.name}
                  </Text>
                  {t.owner && !compact ? (
                    <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 10, maxWidth: 130 }}>
                      {t.owner}
                    </Text>
                  ) : null}
                </View>
              );
            })
          )}
        </View>
      ) : allActive.length > 0 ? (
        <View style={{ gap: 5 }}>
          {allActive.map(({ phase, task }) => (
            <Pressable
              key={task.id}
              accessibilityRole="button"
              onPress={() => setSelectedKey(phase)}
              style={({ pressed }) => ({
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 8,
                backgroundColor: pressed ? c.surface2 : c.surface0,
                borderWidth: 1,
                borderColor: `${c.accent}44`,
              })}
            >
              <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: `${c.accent}24` }}>
                <Text style={{ color: c.accent, fontSize: 10, fontWeight: "700" }}>{task.id}</Text>
              </View>
              <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 12 }}>
                {task.name}
              </Text>
              {task.owner && !compact ? (
                <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 11, maxWidth: 150 }}>
                  {task.owner}
                </Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** One urgent row inside the top AlertBanner for an agent waiting on permission or errored. */
function AlertRow({ reference }: { reference: AgentRef }) {
  const { theme, openAgent, now, coordinatorId } = useEnv();
  const agent = useAgentView(reference);
  if (!agent) return null;
  const c = theme.colors;
  const status = liveStatus(agent, now);
  if (status !== "permission" && status !== "error") return null;
  const role = inferRole(agent.provider, agent.model);
  const isCoord = coordinatorId != null && agent.id === coordinatorId;
  const char = faceOf(role);
  const title = stripKey(agent.title) || "제목 없음";
  const key = KEY_ONLY.exec(agent.title ?? "")?.[1]?.trim();
  const isPerm = status === "permission";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${isPerm ? "허락 대기" : "오류"} ${charName(char)} ${title} 열기`}
      onPress={openAgent ? () => openAgent(reference) : undefined}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 9,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: `${c.statusDanger}88`,
        backgroundColor: pressed ? `${c.statusDanger}2e` : `${c.statusDanger}18`,
      })}
    >
      <Face
        char={char}
        status={status}
        size={26}
        color={c.statusDanger}
        icon={roleIcon(role, undefined, isCoord)}
        seed={agent.id}
        live={false}
      />
      <View
        style={{
          paddingHorizontal: 6,
          paddingVertical: 1,
          borderRadius: 4,
          backgroundColor: `${c.statusDanger}33`,
        }}
      >
        <Text style={{ color: c.statusDanger, fontSize: 10, fontWeight: "700" }}>
          {isPerm ? "허락 대기" : "오류"}
        </Text>
      </View>
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 12, fontWeight: "700" }}>
        {charName(char)}
      </Text>
      <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 12 }}>
        {key ? `[${key}] ${title}` : title}
      </Text>
      {openAgent ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Text style={{ color: c.statusDanger, fontSize: 11, fontWeight: "700" }}>바로 열기</Text>
          <Icon name="ChevronRight" size={13} color={c.statusDanger} />
        </View>
      ) : null}
    </Pressable>
  );
}

/** Slim urgent top banner: appears only when one or more agents need permission or hit an error. */
function AlertBanner() {
  const { now } = useEnv();
  const urgent = useAgents({
    where: (a) => {
      if (a.background || a.status === "closed") return false;
      const s = liveStatus(a, now);
      return s === "permission" || s === "error";
    },
    orderBy: ["lastActivityAt", "desc"],
  });
  if (urgent.length === 0) return null;
  return (
    <View style={{ gap: 6 }}>
      {urgent.map((ref) => (
        <AlertRow key={ref.key} reference={ref} />
      ))}
    </View>
  );
}

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

function TodaySummary({ rootId }: { rootId: string }) {
  const { theme, now } = useEnv();
  const c = theme.colors;
  const readMerges = useRpc(todayRpc);
  const merges = useStrip(() => readMerges({}))?.merges ?? null;
  const midnight = useMemo(() => startOfToday(), [Math.floor(now / 60_000)]);
  const finished = useAgents({
    where: (a) =>
      !a.background &&
      a.id !== rootId &&
      (parentKey(a) !== "" || KEY_ONLY.test(a.title ?? "")) &&
      a.status !== "running" &&
      a.status !== "initializing" &&
      a.attentionReason !== "permission" &&
      Date.parse(a.lastActivityAt) >= midnight,
  }).length;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 9,
        paddingVertical: 3,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c.surface0,
      }}
    >
      <Text style={{ ...TABULAR, color: c.foregroundMuted, fontSize: 11 }}>
        오늘 완료 <Text style={{ color: c.foreground, fontWeight: "700" }}>{finished}</Text>
        {merges != null ? (
          <>
            {" · 병합 "}
            <Text style={{ color: c.accent, fontWeight: "700" }}>{merges}</Text>
          </>
        ) : null}
      </Text>
    </View>
  );
}

/** Coordinator root (from the coordinator git ref) → live agent hierarchy. */
function FlowDiagram({ lead, compact }: { lead: AgentRef | undefined; compact: boolean }) {
  const { theme, size, now, coordinatorId } = useEnv();
  const c = theme.colors;
  const rootId = lead?.id ?? "";
  const inPool = (a: LeadLike & { id: string; background: boolean }) =>
    !a.background && a.status !== "closed" && a.id !== rootId;
  const isAud = (a: AgentLike) => {
    const role = inferRole(a.provider, a.model);
    return role.kind === "advisor" && !isFable(a);
  };
  const groups = useAgents({ where: inPool, groupBy: parentKey });
  const ordered = useAgents({ where: inPool, orderBy: ["createdAt", "asc"] });
  const liveRefs = useAgents({
    where: (a) => {
      const s = liveStatus(a, now);
      return inPool(a) && (s === "running" || s === "permission" || s === "error");
    },
  });
  const recentRefs = useAgents({
    where: (a) =>
      inPool(a) && liveStatus(a, now) === "idle" && now - Date.parse(a.lastActivityAt) < FLOW_RECENT_MS,
  });
  const runningRefs = useAgents({ where: (a) => inPool(a) && liveStatus(a, now) === "running" });
  const permRefs = useAgents({ where: (a) => a.attentionReason === "permission" });
  const leadRunning = useAgents({ where: (a) => a.id === rootId && liveStatus(a, now) === "running" }).length > 0;
  // Treat non-root co-leads (e.g. Opus when Neon holds coordinator) as keyed-like so they attach under root when active.
  const keyedRefs = useAgents({ where: (a) => inPool(a) && (KEY_ONLY.test(a.title ?? "") || isLead(a)) });
  const keyGroups = useAgents({
    where: (a) => inPool(a) && KEY_ONLY.test(a.title ?? ""),
    groupBy: (a) => KEY_ONLY.exec(a.title ?? "")?.[1]?.trim() ?? "",
  });
  const auditorRefs = useAgents({ where: (a) => inPool(a) && isAud(a) });
  const expertRefs = useAgents({ where: (a) => inPool(a) && isFable(a) });
  const [treeW, setTreeW] = useState(0);

  const { tree, ctx } = useMemo(() => {
    const ids = (list: readonly { id: string }[]): IdSet => new Set(list.map((r) => r.id));
    const live = ids(liveRefs);
    const recent = ids(recentRefs);
    const keyed = ids(keyedRefs);
    const auditors = ids(auditorRefs);
    const expertSet = ids(expertRefs);
    const running = ids(runningRefs);
    const perm = ids(permRefs);
    const refKeys = new Map<string, string>();
    for (const g of keyGroups) if (g.key) for (const r of g.items) refKeys.set(r.id, g.key);
    const rank = new Map(ordered.map((r, i) => [r.id, ordered.length - i] as const));
    const refs = new Map<string, AgentRef>();
    const inputs: FlowInput[] = [];
    for (const g of groups) {
      for (const r of g.items) {
        refs.set(r.id, r);
        inputs.push({
          id: r.id,
          parent: g.key === "" ? null : g.key,
          keyed: keyed.has(r.id),
          key: refKeys.get(r.id) ?? null,
          auditor: auditors.has(r.id),
          expert: expertSet.has(r.id),
          glow: running.has(r.id),
          perm: perm.has(r.id),
          active: live.has(r.id) || recent.has(r.id),
          live: live.has(r.id),
          recency: rank.get(r.id) ?? 0,
        });
      }
    }
    if (lead) {
      inputs.push({
        id: lead.id,
        parent: null,
        keyed: false,
        auditor: false,
        active: true,
        live: true,
        recency: 0,
        glow: leadRunning,
        perm: perm.has(lead.id),
      });
    }
    const built = lead ? buildFlowTree(lead.id, inputs, { maxChildren: MAX_FLOW_WORKERS, chainKeys: true }) : null;
    return { tree: built, ctx: { refs, experts: expertSet, compact } satisfies FlowCtx };
  }, [
    lead,
    groups,
    ordered,
    liveRefs,
    recentRefs,
    keyedRefs,
    keyGroups,
    auditorRefs,
    expertRefs,
    runningRefs,
    permRefs,
    leadRunning,
    compact,
  ]);

  const coordSynced = lead != null && coordinatorId != null && lead.id === coordinatorId;

  return (
    <View
      style={{
        padding: size.pad,
        gap: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c.surface1,
        alignItems: "stretch",
      }}
    >
      {/* Panel Header */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ color: c.foreground, fontSize: size.label, fontWeight: "700" }}>지휘 계통</Text>
          {coordSynced ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: 999,
                backgroundColor: `${GOLD}1c`,
                borderWidth: 1,
                borderColor: `${GOLD}55`,
              }}
            >
              <Icon name="Crown" size={11} color={GOLD} />
              <Text style={{ color: GOLD, fontSize: 10, fontWeight: "700" }}>교대 총괄 연동</Text>
            </View>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {rootId ? <TodaySummary rootId={rootId} /> : null}
        </View>
      </View>

      {/* Tree Canvas */}
      {lead && tree ? (
        <View
          style={{
            padding: compact ? 8 : 12,
            borderRadius: 10,
            backgroundColor: c.surface0,
            borderWidth: 1,
            borderColor: c.border,
          }}
        >
          <View onLayout={(e) => setTreeW(Math.round(e.nativeEvent.layout.width))}>
            {treeW > 0 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={leafCount(tree) * FLOW_LEAF_W > treeW}>
                <View style={{ width: Math.max(treeW, leafCount(tree) * FLOW_LEAF_W), paddingVertical: 4 }}>
                  <FlowSubtree node={tree} ctx={ctx} root={lead} />
                </View>
              </ScrollView>
            ) : null}
          </View>
          {tree.children.length === 0 ? (
            <Text style={{ color: c.foregroundMuted, fontSize: size.small, textAlign: "center", paddingTop: 12 }}>
              현재 활동 중인 하위 에이전트 없음
            </Text>
          ) : null}
        </View>
      ) : (
        <View style={{ alignSelf: "center", width: "100%", maxWidth: compact ? undefined : 480 }}>
          <Placeholder label="총괄" text="활성 총괄 세션 없음" icon="Crown" />
        </View>
      )}

      {/* Discreet Legend */}
      <Text style={{ color: c.foregroundMuted, fontSize: 11, textAlign: "center" }}>
        실선 지시 · 점선 독립 감사 · 카드 클릭 시 실행 모델·최근 보고 확인
      </Text>
    </View>
  );
}

export function Board({
  theme,
  layout,
  openAgent,
  onOpenChat,
}: Pick<PluginHostProps, "theme" | "layout"> & { openAgent: OpenAgent; onOpenChat?: () => void }) {
  const anyRunning =
    useAgents({
      where: (a) => !a.background && (a.status === "running" || a.status === "initializing"),
    }).length > 0;
  const turnStarts = useTurnStarts(anyRunning);
  const now = useNow(5_000);
  const coordinatorId = useCoordinatorId();
  const [width, setWidth] = useState(0);
  const size = !layout.compact && width >= WIDE_MIN ? WIDE : NARROW;

  // Prefer the real coordinator-ref holder.
  const coordinatorMatches = useAgents({
    where: (a) => !a.background && a.status !== "closed" && coordinatorId != null && a.id === coordinatorId,
  });
  const leadCandidates = useAgents({ where: (a) => !a.background && isLead(a), orderBy: leadOrder });
  const allLeads = useAgents({ where: isLead });
  const leadChildren = useAgents({ where: (a) => isLead(a) && parentKey(a) !== "", groupBy: parentKey });
  const leadIds = useMemo<IdSet>(() => new Set(allLeads.map((r) => r.id)), [allLeads]);
  const fallbackLead = useMemo(() => {
    const underLead: Set<AgentIdStr> = new Set();
    for (const g of leadChildren) if (leadIds.has(g.key)) for (const r of g.items) underLead.add(r.id);
    return leadCandidates.find((r) => !underLead.has(r.id)) ?? leadCandidates[0];
  }, [leadCandidates, leadChildren, leadIds]);
  const lead = coordinatorMatches[0] ?? fallbackLead;

  const minute = Math.floor(now / 60_000);
  const recent = useAgents({
    where: (a) =>
      !a.background &&
      (isTaskAgent(a) || inferRole(a.provider, a.model).kind === "advisor" || isLead(a)) &&
      (isRunning(a) || Date.parse(a.lastActivityAt) >= minute * 60_000 - FEED_WINDOW_MS),
    orderBy: ["lastActivityAt", "desc"],
  });
  const feedIds = [...new Set([...(lead ? [lead.id] : []), ...recent.map((r) => r.id)])]
    .slice(0, MAX_FEEDS)
    .join(",");
  const feeds = useFeeds(feedIds);
  const env = useMemo<BoardEnv>(
    () => ({ theme, size, openAgent, turnStarts, now, feeds, coordinatorId }),
    [theme, size, openAgent, turnStarts, now, feeds, coordinatorId],
  );
  return (
    <Env.Provider value={env}>
      <View
        style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
        onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
      >
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: size.pad }}>
          <View style={{ width: "100%", maxWidth: MAX_CONTENT, alignSelf: "center", gap: size.wide ? 12 : 10 }}>
            {onOpenChat ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="대화방 열기"
                onPress={onOpenChat}
                style={({ pressed }) => ({
                  alignSelf: "flex-end",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
                })}
              >
                <Icon name="MessagesSquare" size={14} color={theme.colors.accent} />
                <Text style={{ color: theme.colors.foreground, fontSize: size.label, fontWeight: "600" }}>대화방</Text>
              </Pressable>
            ) : null}
            <AlertBanner />
            <UsageHeader theme={theme} size={size} />
            <WorkStrip compact={!size.wide} />
            <FlowDiagram lead={lead} compact={!size.wide} />
          </View>
        </ScrollView>
      </View>
    </Env.Provider>
  );
}
