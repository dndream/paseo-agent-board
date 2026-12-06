/// <reference types="node" />
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RpcInput } from "@getpaseo/plugin";
import type { layoutSetRpc } from "../shared/faces";

// Plugin-local layout state.

function candidateRoots(): string[] {
  const roots: string[] = [];
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    roots.push(here, join(here, ".."));
  } catch {
    // Bundled without import.meta; fall through.
  }
  roots.push(process.cwd());
  return roots;
}

// Docked chat width, kept in <plugin>/state/layout.json.
// The plugin root is the folder holding paseo-plugin.json.
function layoutFile(): string {
  const root = candidateRoots().find((r) => existsSync(join(r, "paseo-plugin.json"))) ?? process.cwd();
  return join(root, "state", "layout.json");
}

type Layout = { chatWidth: number | null; lastRead: number | null; chatCollapsed: boolean };
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function getLayout(): Layout {
  try {
    const raw = JSON.parse(readFileSync(layoutFile(), "utf8")) as Record<string, unknown>;
    return { chatWidth: num(raw.chatWidth), lastRead: num(raw.lastRead), chatCollapsed: raw.chatCollapsed === true };
  } catch {
    return { chatWidth: null, lastRead: null, chatCollapsed: false };
  }
}

export function setLayout({ chatWidth, lastRead, chatCollapsed }: RpcInput<typeof layoutSetRpc>): { ok: boolean } {
  try {
    const file = layoutFile();
    const prev = getLayout();
    const next: Layout = {
      chatWidth: chatWidth != null ? Math.round(chatWidth) : prev.chatWidth,
      lastRead: lastRead != null ? Math.max(Math.round(lastRead), prev.lastRead ?? 0) : prev.lastRead,
      chatCollapsed: chatCollapsed ?? prev.chatCollapsed,
    };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(next));
    return { ok: true };
  } catch (e) {
    console.error("agent-board: layout save failed", e);
    return { ok: false };
  }
}
