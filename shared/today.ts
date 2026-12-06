import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Commits made today on main whose subject marks a merge. null = git unavailable.
export const todayRpc = defineRpc({
  name: "today.merges",
  input: z.object({}),
  output: z.object({ merges: z.number().nullable() }),
});

// Active coordinator holding the coordinator ref ("owner <agentId> <uuid>"), or null if ready/absent.
export const coordinatorRpc = defineRpc({
  name: "coordinator.get",
  input: z.object({}),
  output: z.object({ agentId: z.string().nullable() }),
});
