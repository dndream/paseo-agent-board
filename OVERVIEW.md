Agent board shows every Paseo agent as a live flow tree: the coordinator at the root, the agents it dispatched under it, grouped into task rows by a `[KEY]` prefix in each agent's title. A docked chat panel collects the messages agents and the owner exchange, and the header shows usage windows per account.

Task stages come from the title: words such as "review" or "리뷰" mark a review stage, "merge" or "통합" the merge stage. Roles (lead, advisor, worker) are inferred from each agent's provider and model; edit `shared/roles.ts` to match your own setup and `shared/accounts.ts` to label usage chips.

Optional settings, read from the daemon's environment:

- `AGENT_BOARD_REPO`: a git repository. The board counts today's merge commits on `main` and reads the coordinator from a git ref.
- `AGENT_BOARD_COORD_REF`: that ref (default `refs/board/coordinator`); its blob reads `owner <agentId> <uuid>`.
- `AGENT_BOARD_WORKORDER`: a work-order CSV summarised as phase cards.
- `AGENT_BOARD_CLEANUP=1`: delete finished agents beyond the newest ten through the Paseo CLI, never running agents or their ancestors. Without it the board only logs what it would delete.
- `~/.openrouter_key`: when present, OpenRouter credit is shown as a usage window.

The interface text is Korean.
