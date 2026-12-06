import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Avatar slots. Each role in shared/roles.ts picks one; the slot sets its colour and label.
export type FaceChar =
  | "lead"
  | "expert"
  | "audit1"
  | "audit2"
  | "review"
  | "review2"
  | "impl"
  | "worker"
  | "aux"
  | "senior"
  | "owner"
  | "alt"
  | "fast"
  | "indie"
  | "scout"
  | "trace"
  | "spare";

export const layoutGetRpc = defineRpc({
  name: "layout.get",
  input: z.object({}),
  output: z.object({
    chatWidth: z.number().nullable(),
    lastRead: z.number().nullable(),
    chatCollapsed: z.boolean(),
  }),
});
export const layoutSetRpc = defineRpc({
  name: "layout.set",
  input: z.object({
    chatWidth: z.number().min(0).max(10000).optional(),
    /** 대화방 last-read time, ms since epoch. */
    lastRead: z.number().min(0).optional(),
    chatCollapsed: z.boolean().optional(),
  }),
  output: z.object({ ok: z.boolean() }),
});
