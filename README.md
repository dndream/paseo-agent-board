# Agent board

A [Paseo](https://paseo.sh) plugin that shows your agents as a live board: the coordinator at the root, the agents it dispatched under it, grouped into task rows, with a docked chat panel and usage chips in the header.

The interface text is Korean.

## Install

```sh
paseo plugin install git:dndream/paseo-agent-board
```

Requires Paseo 0.19.1 or newer.

## How it reads your agents

- **Task rows.** Agents whose title starts with `[KEY]` (for example `[B2] implement armor`) are grouped under that key.
- **Stages.** Words in the title mark the stage: `review`, `리뷰` or `감수` for review; `merge` or `통합` for merge.
- **Roles.** Each agent's provider and model decide its role (lead, advisor, worker) and its colour. The table is `shared/roles.ts`; edit it to match your own setup.
- **Usage chips.** Labels for each usage report are set in `shared/accounts.ts`.

## Optional settings

Read from the Paseo daemon's environment:

| Variable | Effect |
|---|---|
| `AGENT_BOARD_REPO` | A git repository. The board counts today's merge commits on `main` and reads the coordinator from a git ref. |
| `AGENT_BOARD_COORD_REF` | That ref (default `refs/board/coordinator`). Its blob reads `owner <agentId> <uuid>`. |
| `AGENT_BOARD_WORKORDER` | Path to a work-order CSV, shown as phase cards. |
| `AGENT_BOARD_CLEANUP=1` | Delete finished agents beyond the newest ten through the Paseo CLI. Running agents and their ancestors are never deleted. Without this, the board only logs what it would delete. |

If `~/.openrouter_key` exists, OpenRouter credit is shown as a usage window.

## Development

```sh
npm ci
npm run typecheck
node test/flowtree.test.mjs
```

After editing a locally installed copy, run `paseo plugin reload agent-board`.
