// Pure tree builder for the flow diagram: no React, no imports (also run directly by node tests).

export interface FlowInput {
  id: string;
  /** Parent agent id from parentAgentId / paseo.parent-agent-id, or null. */
  parent: string | null;
  /** Title starts with "[KEY]". */
  keyed: boolean;
  /** The text inside that leading "[KEY]" (trimmed), when present. Siblings sharing it are peers. */
  key?: string | null;
  /** Reviewer drawn with dashed links to the root and to the expert beside it (Neon / Gemini). */
  auditor: boolean;
  /** Directed expert (Fable): the auditor sits right after it and links to it. */
  expert?: boolean;
  /** Running right now: box and its incoming connector glow. */
  glow?: boolean;
  /** Waiting for a permission answer: red pulse instead of the running glow. */
  perm?: boolean;
  /** Running, needs permission, errored, or recently idle: worth drawing. */
  active: boolean;
  /** Running / permission / error: sorts first. */
  live: boolean;
  /** Last activity time (ms), newer first within the same liveness. */
  recency: number;
}

export interface FlowNode {
  id: string;
  auditor: boolean;
  glow: boolean;
  perm: boolean;
  /** Id of the sibling expert this auditor is also linked to (dashed), if any. */
  linkedTo: string | null;
  /** Id of the adjacent sibling on the left that shares this node's [KEY] (dashed peer link), if any. */
  peerOf: string | null;
  /** Finished itself, kept only because an active descendant hangs under it. */
  dimmed: boolean;
  children: FlowNode[];
  /** Included children not drawn (row cap or depth cap). */
  hidden: number;
}

export const MAX_DEPTH = 4;
export const MAX_CHILDREN = 4;

/**
 * Tree under `rootId`. Parent = the agent's parent link; an agent whose chain does not reach the
 * root attaches to the root when it has a [KEY] title or is an auditor, otherwise it is left out.
 * A node is kept when it is active or has a kept descendant (then it is dimmed if not active).
 */
export function buildFlowTree(
  rootId: string,
  agents: readonly FlowInput[],
  opts: { maxDepth?: number; maxChildren?: number; chainKeys?: boolean } = {},
): FlowNode {
  const maxDepth = opts.maxDepth ?? MAX_DEPTH;
  const maxChildren = opts.maxChildren ?? MAX_CHILDREN;
  const keyOf = new Map<string, string>();
  for (const a of agents) if (a.key) keyOf.set(a.id, a.key);
  const byId = new Map<string, FlowInput>();
  // An auditor hangs directly under the root (independent dashed link), while keeping any
  // MiniMax/DeepSeek helpers that it spawned attached underneath it.
  for (const a of agents) {
    if (a.id === rootId) continue;
    byId.set(a.id, a.auditor ? { ...a, parent: rootId } : a);
  }

  const reachesRoot = (a: FlowInput): boolean => {
    const seen = new Set<string>([a.id]);
    let p = a.parent;
    while (p != null) {
      if (p === rootId) return true;
      if (seen.has(p)) return false;
      seen.add(p);
      p = byId.get(p)?.parent ?? null;
    }
    return false;
  };

  const kids = new Map<string, FlowInput[]>();
  const add = (parent: string, a: FlowInput) => {
    const list = kids.get(parent);
    if (list) list.push(a);
    else kids.set(parent, [a]);
  };
  for (const a of byId.values()) {
    if (a.parent != null && (a.parent === rootId || byId.has(a.parent)) && reachesRoot(a)) add(a.parent, a);
    else if (a.keyed || a.auditor) add(rootId, a);
  }

  // Fixed order by the caller's recency rank only (no live-first jump: boxes keep their place).
  const order = (x: FlowInput, y: FlowInput) => y.recency - x.recency || (x.id < y.id ? -1 : 1);

  // Returns the kept node, or null when it and its whole subtree are finished.
  const build = (a: FlowInput, depth: number): FlowNode | null => {
    const list = (kids.get(a.id) ?? []).slice().sort(order);
    let kept: FlowNode[] = [];
    let beyond = 0;
    for (const k of list) {
      const n = build(k, depth + 1);
      if (n) kept.push(n);
    }
    if (!a.active && kept.length === 0) return null;
    kept = opts.chainKeys ? chainByKey(kept, keyOf) : linkPeers(groupByKey(kept, keyOf), keyOf);
    if (depth >= maxDepth - 1) {
      beyond = kept.length;
      kept.length = 0;
    }
    const shown = kept.slice(0, maxChildren);
    return {
      id: a.id,
      auditor: a.auditor,
      glow: !!a.glow && !a.perm,
      perm: !!a.perm,
      linkedTo: null,
      peerOf: null,
      dimmed: !a.active,
      children: shown,
      hidden: beyond + (kept.length - shown.length),
    };
  };

  const rootKids = (kids.get(rootId) ?? []).slice().sort(order);
  const kept: FlowNode[] = [];
  for (const k of rootKids) {
    const n = build(k, 1);
    if (n) kept.push(n);
  }
  // Auditor goes right after the last expert (else last) and is linked to it.
  const experts = new Set(agents.filter((a) => a.expert).map((a) => a.id));
  const plain = opts.chainKeys ? chainByKey(kept.filter((n) => !n.auditor), keyOf) : groupByKey(kept.filter((n) => !n.auditor), keyOf);
  const auditors = kept.filter((n) => n.auditor);
  let at = plain.length;
  for (let i = plain.length - 1; i >= 0; i--) if (experts.has(plain[i].id)) { at = i + 1; break; }
  const ordered = [...plain];
  for (const aud of auditors) {
    const prev = ordered[at - 1];
    aud.linkedTo = prev && experts.has(prev.id) ? prev.id : null;
    ordered.splice(at++, 0, aud);
  }
  if (!opts.chainKeys) linkPeers(ordered, keyOf);
  const shown = ordered.slice(0, maxChildren);
  return { id: rootId, auditor: false, glow: !!byRoot(agents, rootId)?.glow && !byRoot(agents, rootId)?.perm, perm: !!byRoot(agents, rootId)?.perm, linkedTo: null, peerOf: null, dimmed: false, children: shown, hidden: ordered.length - shown.length };
}

function byRoot(agents: readonly FlowInput[], rootId: string): FlowInput | undefined {
  return agents.find((a) => a.id === rootId);
}

/** Stable regroup: siblings sharing a [KEY] sit next to each other, at the position of the first of them. */
export function groupByKey(nodes: FlowNode[], keyOf: ReadonlyMap<string, string>): FlowNode[] {
  const out: FlowNode[] = [];
  const done: Set<string> = new Set();
  for (const n of nodes) {
    if (done.has(n.id)) continue;
    out.push(n);
    done.add(n.id);
    const k = keyOf.get(n.id);
    if (!k) continue;
    for (const m of nodes) {
      if (!done.has(m.id) && keyOf.get(m.id) === k) {
        out.push(m);
        done.add(m.id);
      }
    }
  }
  return out;
}

/** Marks each node whose left neighbour shares its [KEY] (and has no auditor/expert link) as that neighbour's peer. */
export function linkPeers(nodes: FlowNode[], keyOf: ReadonlyMap<string, string>): FlowNode[] {
  for (let i = 1; i < nodes.length; i++) {
    const k = keyOf.get(nodes[i].id);
    if (k && nodes[i].linkedTo == null && keyOf.get(nodes[i - 1].id) === k) nodes[i].peerOf = nodes[i - 1].id;
  }
  return nodes;
}

/**
 * Stage chain: a later sibling sharing an earlier sibling's [KEY] (review, merge of the same task)
 * hangs under it instead of beside it, so one task reads top to bottom. Input order is kept.
 */
export function chainByKey(nodes: FlowNode[], keyOf: ReadonlyMap<string, string>): FlowNode[] {
  const out: FlowNode[] = [];
  const tail = new Map<string, FlowNode>();
  for (const n of nodes) {
    const k = n.auditor ? undefined : keyOf.get(n.id);
    const prev = k ? tail.get(k) : undefined;
    if (prev) prev.children.push(n);
    else out.push(n);
    if (k) tail.set(k, n);
  }
  return out;
}
