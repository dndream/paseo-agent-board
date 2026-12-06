// Pure check for client/flowtree.ts: run with `node test/flowtree.test.mjs` (Node 22+ strips types).
import assert from "node:assert/strict";
import { buildFlowTree } from "../client/flowtree.ts";

const mk = (id, o = {}) => ({ id, parent: null, keyed: !!o.key, key: null, auditor: false, active: true, live: true, recency: 0, ...o });
const kids = (t) => t.children.map((c) => c.id);

// Same-KEY siblings are pulled adjacent and linked; a different KEY in between is moved out.
{
  const t = buildFlowTree("root", [
    mk("root"),
    mk("a1", { key: "P1-C3", recency: 5 }),
    mk("b1", { key: "P2-X", recency: 4 }),
    mk("a2", { key: "P1-C3", recency: 3 }),
  ], { maxChildren: 6 });
  assert.deepEqual(kids(t), ["a1", "a2", "b1"]);
  const by = Object.fromEntries(t.children.map((c) => [c.id, c]));
  assert.equal(by.a2.peerOf, "a1");
  assert.equal(by.a1.peerOf, null);
  assert.equal(by.b1.peerOf, null);
}
// Different KEYs and keyless siblings are not linked.
{
  const t = buildFlowTree("root", [mk("root"), mk("x", { key: "A" }), mk("y", { key: "B" }), mk("z")], { maxChildren: 6 });
  assert.ok(t.children.every((c) => c.peerOf == null && c.linkedTo == null));
}
// Peers also link below a non-root parent.
{
  const t = buildFlowTree("root", [
    mk("root"), mk("p", { key: "P9", parent: "root" }),
    mk("c1", { parent: "p", key: "Q", recency: 2 }), mk("c2", { parent: "p", key: "Q", recency: 1 }),
  ], { maxChildren: 6 });
  assert.equal(t.children[0].children[1].peerOf, "c1");
}
// Auditor <-> expert link unchanged, and not duplicated as a peer link.
{
  const t = buildFlowTree("root", [
    mk("root"), mk("w", { key: "K", recency: 3 }), mk("fab", { expert: true, key: "K", recency: 2 }),
    mk("neon", { auditor: true, key: "K", recency: 1 }),
  ], { maxChildren: 6 });
  const by = Object.fromEntries(t.children.map((c) => [c.id, c]));
  assert.deepEqual(kids(t), ["w", "fab", "neon"]);
  assert.equal(by.neon.linkedTo, "fab");
  assert.equal(by.neon.peerOf, null);
  assert.equal(by.fab.peerOf, "w");
}
console.log("flowtree ok");

// chainKeys: same-KEY stages hang one under another (oldest on top); other keys stay side by side.
{
  const t = buildFlowTree("root", [
    mk("root"),
    mk("impl", { key: "K", recency: 3 }),
    mk("other", { key: "Z", recency: 2 }),
    mk("rev", { key: "K", recency: 1 }),
  ], { maxChildren: 9, chainKeys: true });
  assert.deepEqual(kids(t), ["impl", "other"]);
  assert.deepEqual(kids(t.children[0]), ["rev"]);
  console.log("chain ok");
}
// Auditor keeps its spawned helper children attached underneath it.
{
  const t = buildFlowTree("root", [
    mk("root"),
    mk("neon", { auditor: true, recency: 3 }),
    mk("helper", { parent: "neon", key: "P0-FIX", recency: 2 }),
  ], { maxChildren: 6, chainKeys: true });
  assert.deepEqual(kids(t), ["neon"]);
  assert.deepEqual(kids(t.children[0]), ["helper"]);
  console.log("auditor-helper ok");
}
