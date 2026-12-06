// Usage chip labels. Each Paseo usage report is matched by its source ID and, optionally, a
// substring of its display name ("Source (Account)"). First match wins.
// `hide: true` drops the report (the built-in Antigravity card duplicates 젬1).
// Reports that match no rule show their display name.

export interface AccountRule {
  readonly source: string;
  readonly match?: string;
  readonly short: string;
  readonly hide?: boolean;
}

export const ACCOUNT_RULES: readonly AccountRule[] = [
  // One rule per Claude account, matching part of its display name, e.g.
  // { source: "claude", match: "(work)", short: "Claude W" },
  { source: "claude", short: "Claude" },
  { source: "codex", short: "짚" },
  { source: "agy-accounts", match: "(1)", short: "젬1" },
  { source: "agy-accounts", match: "(2)", short: "젬2" },
  { source: "openrouter", short: "OR" },
  { source: "antigravity", short: "Antigravity", hide: true },
];

export function accountRule(source: string, displayName: string): AccountRule | null {
  return (
    ACCOUNT_RULES.find(
      (rule) => rule.source === source && (rule.match == null || displayName.includes(rule.match)),
    ) ?? null
  );
}

// Order of chips in the header; unmatched reports go last.
export function accountOrder(short: string): number {
  const index = ACCOUNT_RULES.findIndex((rule) => rule.short === short);
  return index < 0 ? ACCOUNT_RULES.length : index;
}
