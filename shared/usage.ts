import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Sanitized usage rows for the board. The daemon-side handler maps every report to its short
// label, so account names, emails and IDs never reach the client.
export const UsageWindowRow = z.object({
  id: z.string(),
  label: z.string(),
  shortLabel: z.string().nullable().optional(),
  summary: z.boolean().optional(),
  usedPct: z.number().nullable().optional(),
  remainingPct: z.number().nullable().optional(),
  resetsAt: z.string().nullable().optional(),
  durationSeconds: z.number().nullable().optional(),
});

export const UsageRow = z.object({
  short: z.string(),
  source: z.string(),
  order: z.number(),
  available: z.boolean(),
  error: z.string().nullable(),
  fetchedAt: z.string().nullable(),
  windows: z.array(UsageWindowRow),
});

export const usageRpc = defineRpc({
  name: "usage.rows",
  // refresh: ask the daemon to re-fetch (5-minute floor); force: manual button (30-second floor).
  input: z.object({ refresh: z.boolean(), force: z.boolean().optional() }),
  output: z.object({ rows: z.array(UsageRow), refreshedAt: z.number().nullable() }),
});
