import { type PluginHostProps, type PluginPaseoApi, usePaseo } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";

// Shared timeline feed: tail fetch + live subscription per agent, used by the board and 대화방.
// Live message events trigger a debounced (1.5s) tail re-read so streamed chunks arrive merged
// by the projected view; tool events update the "지금" line directly.

type Theme = PluginHostProps["theme"];
type Paseo = PluginPaseoApi;
type TimelinePage = Awaited<ReturnType<ReturnType<Paseo["agents"]["ref"]>["timeline"]["refetch"]>>;
type TimelineItem = TimelinePage["entries"][number]["item"];
type Release = () => void;
type SetTimeoutFn = typeof setTimeout;
type TimerId = ReturnType<SetTimeoutFn>;
type AgentId = string;
type Flag = boolean;
type Activity = string | null;

const PAGE_LIMIT = 40;
const REFETCH_DELAY_MS = 1500;
export const MAX_FEEDS = 12;
export const CLAMP_LINES = 6;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** Silent acks: a message whose whole text is "·" or "." is never drawn as a bubble. */
export function isSilentAck(text: string): boolean {
  const t = text.trim();
  return t === "·" || t === ".";
}

/** Plain text for previews: no headings, list markers, quotes, bold/italic, backticks or link syntax. */
export function stripMarkdown(text: string): string {
  return text
    .replace(/```[^\n]*\n?/g, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)/g, "$1$2")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/\*\*|__|`/g, "");
}

export function maskEmails(text: string): string {
  return text.replace(EMAIL_RE, "•••@•••");
}

export interface Msg {
  key: string;
  agentId: string;
  kind: "user" | "assistant";
  text: string;
  at: number;
  seq: number;
}
export type MsgList = readonly Msg[];

export interface SubTask {
  id: string;
  kind: string;
  label: string;
  running: boolean;
  failed: boolean;
}
export interface Feed {
  msgs: MsgList;
  /** Current tool/activity while a turn runs, else null. */
  activity: Activity;
  /** In-process helper agents (sub_agent tool calls) since the last instruction, oldest first. */
  subs: readonly SubTask[];
}
export type FeedMap = ReadonlyMap<AgentId, Feed>;

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const clip = (text: string, n = 60) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
};

/** One-line Korean description of a tool call or reasoning item; file paths reduced to names. */
export function activityText(item: TimelineItem): Activity {
  if (item.type === "reasoning") return "생각 중";
  if (item.type !== "tool_call") return null;
  const d = item.detail;
  let text: string;
  switch (d.type) {
    case "shell":
      text = `명령 실행 · ${clip(d.command, 48)}`;
      break;
    case "read":
      text = `읽는 중 · ${baseName(d.filePath)}`;
      break;
    case "edit":
    case "write":
      text = `수정 중 · ${baseName(d.filePath)}`;
      break;
    case "search":
      text = `검색 · ${clip(d.query, 40)}`;
      break;
    case "fetch":
      text = "웹 문서 읽는 중";
      break;
    case "sub_agent":
      text = `하위 작업 · ${clip(d.description ?? d.subAgentType ?? "", 40)}`;
      break;
    case "plain_text":
      text = clip(d.label ?? item.name, 48);
      break;
    case "plan":
      text = "계획 작성 중";
      break;
    default:
      text = clip(item.name, 40);
  }
  return maskEmails(text);
}

function toFeed(agentId: string, page: TimelinePage): Feed {
  const msgs: Msg[] = [];
  let activity: Activity = null;
  let subs = new Map<string, SubTask>();
  for (const entry of page.entries) {
    const item = entry.item;
    if (item.type === "user_message") subs = new Map();
    if (item.type === "tool_call" && item.detail.type === "sub_agent") {
      const d = item.detail;
      subs.set(item.callId, {
        id: item.callId,
        kind: clip(d.subAgentType ?? "helper", 20),
        label: maskEmails(clip(d.description ?? "", 60)),
        running: item.status === "running",
        failed: item.status === "failed",
      });
    }
    if (item.type === "user_message" || item.type === "assistant_message") {
      activity = null;
      if (!item.text.trim() || isSilentAck(item.text)) continue;
      const at = Date.parse(entry.timestamp);
      msgs.push({
        key: `${agentId}:${page.epoch}:${entry.seqStart}`,
        agentId,
        kind: item.type === "user_message" ? "user" : "assistant",
        text: maskEmails(item.text),
        at: Number.isNaN(at) ? 0 : at,
        seq: entry.seqStart,
      });
    } else {
      const a = activityText(item);
      if (a) activity = a;
    }
  }
  return { msgs, activity, subs: [...subs.values()] };
}

/** Feeds for a comma-joined id list (stable string so the effect only reruns on real changes). */
export function useFeeds(ids: string): FeedMap {
  const paseo = usePaseo();
  const [feeds, setFeeds] = useState<FeedMap>(new Map());
  const subs = useRef(new Map<AgentId, Release>());
  const timers = useRef(new Map<AgentId, TimerId>());
  const alive = useRef(true);

  const update = useCallback((agentId: AgentId, fn: (prev: Feed) => Feed) => {
    setFeeds((prev) => {
      const old = prev.get(agentId) ?? { msgs: [], activity: null, subs: [] };
      const next = fn(old);
      if (next === old) return prev;
      const map = new Map(prev);
      map.set(agentId, next);
      return map;
    });
  }, []);

  const fetchAgent = useCallback(
    async (agentId: AgentId) => {
      try {
        const page = await paseo.agents
          .ref(agentId)
          .timeline.refetch({ direction: "tail", limit: PAGE_LIMIT, projection: "projected" });
        if (!alive.current || !subs.current.has(agentId)) return;
        const feed = toFeed(agentId, page);
        update(agentId, () => feed);
      } catch {
        // Keep this agent's previous feed.
      }
    },
    [paseo, update],
  );

  const schedule = useCallback(
    (agentId: AgentId) => {
      const old = timers.current.get(agentId);
      if (old) clearTimeout(old);
      timers.current.set(
        agentId,
        setTimeout(() => {
          timers.current.delete(agentId);
          void fetchAgent(agentId);
        }, REFETCH_DELAY_MS),
      );
    },
    [fetchAgent],
  );

  useEffect(() => {
    alive.current = true;
    const wanted = new Set(ids ? ids.split(",").slice(0, MAX_FEEDS) : []);
    for (const [id, release] of subs.current) {
      if (wanted.has(id)) continue;
      release();
      subs.current.delete(id);
      const t = timers.current.get(id);
      if (t) clearTimeout(t);
      timers.current.delete(id);
    }
    setFeeds((prev) => {
      const next = new Map([...prev].filter(([id]) => wanted.has(id)));
      return next.size === prev.size ? prev : next;
    });
    for (const id of wanted) {
      if (subs.current.has(id)) continue;
      try {
        const sub = paseo.agents.ref(id).timeline.subscribe((message) => {
          const event = message.event;
          if (event.type === "replacement" || event.type === "rewind") {
            void fetchAgent(id);
          } else if (event.type === "timeline") {
            const item = event.item;
            if (item.type === "user_message" || item.type === "assistant_message") {
              schedule(id);
            } else {
              if (item.type === "tool_call" && item.detail.type === "sub_agent") schedule(id);
              const a = activityText(item);
              if (a) update(id, (f) => (f.activity === a ? f : { ...f, activity: a }));
            }
          } else if (event.type === "turn_completed" || event.type === "turn_failed") {
            update(id, (f) => (f.activity == null ? f : { ...f, activity: null }));
            schedule(id);
          }
        });
        sub.ready.catch(() => undefined);
        subs.current.set(id, sub);
      } catch {
        subs.current.set(id, () => undefined);
      }
      void fetchAgent(id);
    }
  }, [ids, paseo, fetchAgent, schedule, update]);

  useEffect(
    () => () => {
      alive.current = false;
      for (const release of subs.current.values()) release();
      subs.current.clear();
      for (const t of timers.current.values()) clearTimeout(t);
      timers.current.clear();
    },
    [],
  );

  return feeds;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
export function hhmm(at: number): string {
  const d = new Date(at);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function isLong(text: string, lines: number): Flag {
  return text.split("\n").length > lines || text.length > lines * 60;
}

/** Message text clamped to `lines` with a 더 보기 toggle. */
export function Body({
  text,
  color,
  theme,
  lines = CLAMP_LINES,
  fontSize = 14,
}: {
  text: string;
  color: string;
  theme: Theme;
  lines?: number;
  fontSize?: number;
}) {
  const [open, setOpen] = useState(false);
  const long = isLong(text, lines);
  return (
    <View style={{ gap: 2 }}>
      <Text
        selectable
        numberOfLines={long && !open ? lines : undefined}
        style={{ color, fontSize, lineHeight: Math.round(fontSize * 1.55) }}
      >
        {text}
      </Text>
      {long ? (
        <Pressable accessibilityRole="button" onPress={() => setOpen((v) => !v)} hitSlop={6}>
          <Text style={{ color: theme.colors.accent, fontSize: 12 }}>{open ? "접기" : "더 보기"}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
