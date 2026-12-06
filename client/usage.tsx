import { type PluginHostProps, useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { RpcOutput } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { usageRpc } from "../shared/usage";
import { hhmm } from "./feed";
import { formatReset } from "./format";
import { type Sizes, sourceIcon } from "./look";

type UsageRow = RpcOutput<typeof usageRpc>["rows"][number];
type UsageWindow = UsageRow["windows"][number];
type UsageList = readonly UsageRow[];
type ErrorText = string | null;
type Theme = PluginHostProps["theme"];

const REFRESH_MS = 5 * 60 * 1000;
const FIVE_HOURS = 5 * 3600;
const WEEK = 7 * 24 * 3600;
const LIMIT_PCT = 2;
const TABULAR = { fontVariant: ["tabular-nums" as const] };

function useUsage(): {
  entries: UsageList;
  refreshedAt: number | null;
  loading: boolean;
  error: ErrorText;
  refreshNow: () => void;
} {
  const read = useRpc(usageRpc);
  const [entries, setEntries] = useState<UsageList>([]);
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ErrorText>(null);

  const load = useCallback(
    async (force = false) => {
      setLoading(true);
      try {
        const result = await read({ refresh: true, force });
        setEntries(result.rows);
        setRefreshedAt(result.refreshedAt ?? Date.now());
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [read],
  );

  useEffect(() => {
    void load(false);
    const timer = setInterval(() => void load(false), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const refreshNow = useCallback(() => {
    if (!loading) void load(true);
  }, [loading, load]);

  return { entries, refreshedAt, loading, error, refreshNow };
}

function pickWindow(windows: readonly UsageWindow[], kind: "session" | "weekly"): UsageWindow | null {
  const fits = (w: UsageWindow) => {
    if (w.durationSeconds != null) {
      return kind === "session" ? w.durationSeconds <= FIVE_HOURS : w.durationSeconds === WEEK;
    }
    const id = `${w.id} ${w.label}`.toLowerCase();
    return kind === "session" ? /5h|5-hour|five|session/.test(id) : /week|7d/.test(id);
  };
  const candidates = windows.filter((w) => fits(w) && w.usedPct != null);
  return candidates.find((w) => w.summary) ?? candidates[0] ?? null;
}

interface Chip {
  key: string;
  short: string;
  source: string;
  order: number;
  available: boolean;
  error: string | null;
  weekly: UsageWindow | null;
  session: UsageWindow | null;
  fable: UsageWindow | null;
  credit: UsageWindow | null;
}

function toChips(entries: UsageList): Chip[] {
  return entries.map((entry) => ({
    key: entry.short,
    short: entry.short,
    source: entry.source,
    order: entry.order,
    available: entry.available,
    error: entry.error,
    weekly: pickWindow(entry.windows, "weekly"),
    session: pickWindow(entry.windows, "session"),
    fable: entry.windows.find((w) => /fable/i.test(`${w.id} ${w.label}`)) ?? null,
    credit: entry.windows.find((w) => w.id === "credit") ?? null,
  }));
}

function used(w: UsageWindow | null): number | null {
  if (!w) return null;
  if (w.usedPct != null) return w.usedPct;
  return w.remainingPct != null ? 100 - w.remainingPct : null;
}

function burnRate(w: UsageWindow | null, now: number): number | null {
  const pct = used(w);
  if (!w?.resetsAt || pct == null) return null;
  const reset = Date.parse(w.resetsAt);
  if (Number.isNaN(reset)) return null;
  const start = reset - (w.durationSeconds ?? WEEK) * 1000;
  const hours = (now - start) / 3600000;
  return hours > 0.1 ? pct / hours : null;
}

function barColor(theme: Theme, usedPct: number | null): string {
  const remaining = usedPct == null ? null : 100 - usedPct;
  if (remaining == null) return theme.colors.border;
  if (remaining <= 10) return theme.colors.statusDanger;
  if (remaining <= 30) return theme.colors.statusWarning;
  return theme.colors.statusSuccess;
}

function Bar({ theme, used: usedPct, height = 4 }: { theme: Theme; used: number | null; height?: number }) {
  const remaining = usedPct == null ? null : 100 - usedPct;
  const color = barColor(theme, usedPct);
  return (
    <View style={{ height, borderRadius: height / 2, backgroundColor: theme.colors.surface2, overflow: "hidden" }}>
      <View
        style={{
          height,
          borderRadius: height / 2,
          width: `${Math.min(100, Math.max(0, remaining ?? 0))}%`,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

/** Compact aligned meter row: label on left, tabular % on right, sleek bar below. */
function MeterRow({
  theme,
  size,
  label,
  used: usedPct,
  showUsed,
  primary,
}: {
  theme: Theme;
  size: Sizes;
  label: string;
  used: number | null;
  showUsed: boolean;
  primary?: boolean;
}) {
  const shown = usedPct == null ? null : showUsed ? usedPct : 100 - usedPct;
  const remaining = usedPct == null ? null : 100 - usedPct;
  const valueColor =
    remaining == null
      ? theme.colors.foregroundMuted
      : remaining <= 10
        ? theme.colors.statusDanger
        : remaining <= 30
          ? theme.colors.statusWarning
          : theme.colors.foreground;
  return (
    <View style={{ gap: 3 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 4 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: size.small - 1 }}>
          {label}
        </Text>
        <Text
          numberOfLines={1}
          style={{
            ...TABULAR,
            color: valueColor,
            fontSize: primary ? size.title : size.label,
            fontWeight: primary ? "700" : "600",
          }}
        >
          {shown == null ? "-" : `${Math.round(shown)}%`}
        </Text>
      </View>
      <Bar theme={theme} used={usedPct} height={primary ? 5 : 4} />
    </View>
  );
}

function UsageChip({
  chip,
  theme,
  showUsed,
  open,
  onToggle,
  now,
  size,
}: {
  size: Sizes;
  chip: Chip;
  theme: Theme;
  showUsed: boolean;
  open: boolean;
  onToggle: () => void;
  now: number;
}) {
  const c = theme.colors;
  const weeklyUsed = used(chip.weekly);
  const sessionUsed = used(chip.session);
  const fableUsed = used(chip.fable);
  const isMax = chip.short === "클Max";
  const fableReady =
    isMax && sessionUsed != null && weeklyUsed != null
      ? sessionUsed < 60 && weeklyUsed < 85 && (fableUsed == null || fableUsed < 85)
      : null;
  const limited =
    (weeklyUsed != null && 100 - weeklyUsed <= LIMIT_PCT) ||
    (sessionUsed != null && 100 - sessionUsed <= LIMIT_PCT);
  const shown = weeklyUsed == null ? null : showUsed ? weeklyUsed : 100 - weeklyUsed;
  const rate = burnRate(chip.weekly, now);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${chip.short} 주간 ${shown == null ? "-" : Math.round(shown)}% ${showUsed ? "사용" : "남음"}`}
      onPress={onToggle}
      style={({ pressed }) => ({
        flexGrow: 1,
        flexBasis: size.wide ? 148 : 112,
        minWidth: size.wide ? 132 : 104,
        paddingHorizontal: size.wide ? 11 : 9,
        paddingVertical: size.wide ? 9 : 7,
        gap: 6,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: limited ? c.statusDanger : open ? c.accent : c.border,
        backgroundColor: pressed || open ? c.surface2 : c.surface1,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, minWidth: 0 }}>
        <Icon name={sourceIcon(chip.source)} size={13} color={limited ? c.statusDanger : c.accent} />
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foreground, fontSize: size.label, fontWeight: "700" }}>
          {chip.short}
        </Text>
        <View style={{ flex: 1 }} />
        {limited ? (
          <View
            style={{
              paddingHorizontal: 5,
              paddingVertical: 1,
              borderRadius: 4,
              backgroundColor: `${c.statusDanger}24`,
            }}
          >
            <Text style={{ color: c.statusDanger, fontSize: 10, fontWeight: "700" }}>제한</Text>
          </View>
        ) : rate != null ? (
          <Text numberOfLines={1} style={{ ...TABULAR, color: c.foregroundMuted, fontSize: 10 }}>
            {rate.toFixed(1)}/h
          </Text>
        ) : null}
      </View>

      {chip.available && chip.credit ? (
        <View style={{ gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 4 }}>
            <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: size.small - 1 }}>
              잔액
            </Text>
            <Text numberOfLines={1} style={{ ...TABULAR, color: c.foreground, fontSize: size.title, fontWeight: "700" }}>
              {chip.credit.shortLabel ?? "-"}
            </Text>
          </View>
          <Bar theme={theme} used={used(chip.credit)} height={5} />
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 10 }}>
            {chip.credit.label}
          </Text>
        </View>
      ) : chip.available ? (
        <View style={{ gap: 6 }}>
          <MeterRow theme={theme} size={size} label="주간" used={weeklyUsed} showUsed={showUsed} primary />
          <MeterRow theme={theme} size={size} label="5h" used={sessionUsed} showUsed={showUsed} />
          {open ? (
            <View
              style={{
                gap: 4,
                paddingTop: 5,
                borderTopWidth: 1,
                borderTopColor: c.border,
              }}
            >
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 6 }}>
                <Text numberOfLines={1} style={{ ...TABULAR, color: c.foregroundMuted, fontSize: 10 }}>
                  5h {formatReset(chip.session?.resetsAt, now) ?? "-"}
                </Text>
                <Text numberOfLines={1} style={{ ...TABULAR, color: c.foregroundMuted, fontSize: 10 }}>
                  주 {formatReset(chip.weekly?.resetsAt, now) ?? "-"}
                </Text>
              </View>
              {fableReady != null ? (
                <Text
                  numberOfLines={1}
                  style={{
                    color: fableReady ? c.statusSuccess : c.statusWarning,
                    fontSize: 10,
                    fontWeight: "700",
                  }}
                >
                  {fableReady
                    ? `전문가(Fable) 호출 가능${fableUsed != null ? ` · 주간 ${Math.round(fableUsed)}%` : ""}`
                    : "전문가(Fable) 예산 대기 (5h<60 · 주간<85)"}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : (
        <Text numberOfLines={2} style={{ color: c.statusDanger, fontSize: size.small - 1 }}>
          {chip.error ?? "사용 불가"}
        </Text>
      )}
    </Pressable>
  );
}

function ModePill({
  theme,
  showUsed,
  onChange,
}: {
  theme: Theme;
  showUsed: boolean;
  onChange: (used: boolean) => void;
}) {
  const c = theme.colors;
  const opt = (label: string, active: boolean, next: boolean) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label} 표시`}
      onPress={() => onChange(next)}
      style={{
        paddingHorizontal: 9,
        paddingVertical: 3,
        borderRadius: 6,
        backgroundColor: active ? c.surface2 : "transparent",
      }}
    >
      <Text style={{ color: active ? c.accent : c.foregroundMuted, fontSize: 11, fontWeight: active ? "700" : "500" }}>
        {label}
      </Text>
    </Pressable>
  );
  return (
    <View
      style={{
        flexDirection: "row",
        padding: 2,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c.surface1,
      }}
    >
      {opt("남음", !showUsed, false)}
      {opt("사용", showUsed, true)}
    </View>
  );
}

export function UsageHeader({ theme, size }: { theme: Theme; size: Sizes }) {
  const { entries, refreshedAt, loading, error, refreshNow } = useUsage();
  const chips = useMemo(() => toChips(entries), [entries]);
  const [showUsed, setShowUsed] = useState(false);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const c = theme.colors;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text style={{ color: c.foreground, fontSize: size.label, fontWeight: "700" }}>계정 사용량</Text>
          {refreshedAt ? (
            <Text style={{ ...TABULAR, color: c.foregroundMuted, fontSize: 11 }}>
              {loading ? "갱신 중…" : `${hhmm(refreshedAt)} 갱신`}
            </Text>
          ) : null}
          {size.wide && !open ? (
            <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>· 카드 클릭 시 리셋/Fable 예산</Text>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="사용량 새로고침"
            onPress={refreshNow}
            disabled={loading}
            hitSlop={6}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 7,
              borderWidth: 1,
              borderColor: c.border,
              backgroundColor: pressed ? c.surface2 : c.surface1,
              opacity: loading ? 0.5 : 1,
            })}
          >
            <Icon name="RefreshCw" size={12} color={loading ? c.accent : c.foregroundMuted} />
            {size.wide ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600" }}>새로고침</Text>
            ) : null}
          </Pressable>
          <ModePill theme={theme} showUsed={showUsed} onChange={setShowUsed} />
        </View>
      </View>
      {error ? (
        <Text numberOfLines={2} style={{ color: c.statusDanger, fontSize: size.small }}>
          {error}
        </Text>
      ) : null}
      {!error && chips.length === 0 ? (
        <Text style={{ color: c.foregroundMuted, fontSize: size.small }}>사용량 불러오는 중…</Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: size.wide ? 8 : 6 }}>
        {chips.map((chip) => (
          <UsageChip
            key={chip.key}
            chip={chip}
            theme={theme}
            showUsed={showUsed}
            open={open}
            onToggle={() => setOpen((v) => !v)}
            now={now}
            size={size}
          />
        ))}
      </View>
    </View>
  );
}
