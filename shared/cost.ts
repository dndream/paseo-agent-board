import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Per-agent cost for the board: tokens not served from cache (input + output) and the wall-clock
// span from creation to last activity. tokens is null when the provider keeps no readable record
// (Antigravity, or a Codex log already removed).
export const costRpc = defineRpc({
  name: "cost.get",
  input: z.object({ ids: z.array(z.string().max(64)).max(60) }),
  output: z.object({
    items: z.record(
      z.string(),
      z.object({
        tokens: z.number().nullable(),
        start: z.number().nullable(),
        end: z.number().nullable(),
      }),
    ),
  }),
});
