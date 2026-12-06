import type { PluginServerContext } from "@getpaseo/plugin/server";
import { DRY_RUN, cleanupPass } from "./server/cleanup";
import { getLayout, setLayout } from "./server/faces";
import { layoutGetRpc, layoutSetRpc } from "./shared/faces";
import { readCosts } from "./server/cost";
import { costRpc } from "./shared/cost";
import { readUsage } from "./server/usage";
import { usageRpc } from "./shared/usage";
import { readWorkorder } from "./server/workorder";
import { workorderRpc } from "./shared/workorder";
import { readCoordinator, readMerges } from "./server/today";
import { coordinatorRpc, todayRpc } from "./shared/today";
import { OpenRouterInput, fetchOpenRouter } from "./server/openrouter";

const CLEANUP_MS = 10 * 60 * 1000;
const FIRST_PASS_MS = 15 * 1000;

export default function contribute(server: PluginServerContext) {
  server.handle(layoutGetRpc, getLayout);
  server.handle(layoutSetRpc, setLayout);
  server.handle(costRpc, readCosts);
  server.handle(usageRpc, readUsage);
  server.handle(workorderRpc, readWorkorder);
  server.handle(todayRpc, readMerges);
  server.handle(coordinatorRpc, readCoordinator);
  server.registerUsageSource({
    id: "openrouter",
    label: "OpenRouter",
    providers: ["claude-openrouter"],
    input: OpenRouterInput,
    async discover(scope) {
      if (scope.kind === "session" && scope.provider !== "claude-openrouter") return [];
      return [{ key: "openrouter", label: "OpenRouter", harness: "OpenRouter", input: {} }];
    },
    fetch: fetchOpenRouter,
  });
  // Finished-agent cleanup: once shortly after start, then every 10 minutes.
  const first = setTimeout(() => void cleanupPass(DRY_RUN), FIRST_PASS_MS);
  const timer = setInterval(() => void cleanupPass(DRY_RUN), CLEANUP_MS);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
