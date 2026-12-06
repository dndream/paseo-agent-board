import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const TaskItem = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  owner: z.string(),
});

// Per-phase summary of the work-order CSV (plus full task list per phase for interactive inspection).
export const PhaseRow = z.object({
  key: z.string(),
  remaining: z.number(),
  activeCount: z.number(),
  blockedCount: z.number(),
  active: z.object({ id: z.string(), name: z.string() }).nullable(),
  tasks: z.array(TaskItem),
});

export const workorderRpc = defineRpc({
  name: "workorder.phases",
  input: z.object({}),
  output: z.object({ ok: z.boolean(), phases: z.array(PhaseRow) }),
});
