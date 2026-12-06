/// <reference types="node" />
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { UsageReport, UsageWindow } from "@getpaseo/plugin/server";

// OpenRouter prepaid credit of the sub-worker key (~/.openrouter_key), shown as one usage window.
// Reads GET /api/v1/key; the key never leaves this process except to openrouter.ai.

export const OpenRouterInput = z.object({});

function key(): string {
  return readFileSync(join(homedir(), ".openrouter_key"), "utf8").trim();
}

function tone(used: number): UsageWindow["tone"] {
  return used >= 90 ? "danger" : used >= 70 ? "warning" : "ok";
}

export async function fetchOpenRouter(): Promise<UsageReport> {
  try {
    const res = await Promise.race([
      fetch("https://openrouter.ai/api/v1/key", {
        headers: { Authorization: `Bearer ${key()}` },
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("OpenRouter timeout")), 15_000)),
    ]);
    if (!res.ok) return { status: "error", error: `OpenRouter HTTP ${res.status}` };
    const d = ((await res.json()) as { data?: { usage?: number; limit?: number | null } }).data ?? {};
    const spent = Number(d.usage ?? 0);
    const limit = Number(d.limit ?? 0);
    if (!limit) return { status: "error", error: "OpenRouter key has no credit limit" };
    const used = Math.min(100, (spent / limit) * 100);
    return {
      status: "available",
      windows: [
        {
          id: "credit",
          label: `Credit $${spent.toFixed(2)} / $${limit.toFixed(0)}`,
          shortLabel: `$${(limit - spent).toFixed(2)}`,
          summary: true,
          usedPct: used,
          remainingPct: 100 - used,
          resetsAt: null,
          tone: tone(used),
        },
      ],
    };
  } catch (e) {
    return { status: "error", error: e instanceof Error ? e.message : String(e) };
  }
}
