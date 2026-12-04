import { describe, expect, it } from "vitest";
import { prerequisitesByNode, roadmapTiers } from "../src/roadmap-layout.js";

const nodes = (...keys: string[]) => keys.map((nodeKey) => ({ nodeKey }));
const edge = (fromNodeKey: string, toNodeKey: string) => ({ fromNodeKey, toNodeKey });
const keys = (tiers: { nodeKey: string }[][]) => tiers.map((t) => t.map((n) => n.nodeKey));

describe("roadmapTiers", () => {
  it("puts every prerequisite in a tier above the nodes that build on it", () => {
    // a → b → d, a → c → d, and e on its own.
    const tiers = roadmapTiers(nodes("d", "c", "b", "a", "e"), [edge("a", "b"), edge("a", "c"), edge("b", "d"), edge("c", "d")]);
    expect(keys(tiers)).toEqual([["a", "e"], ["c", "b"], ["d"]]);
  });

  it("places a node by its deepest prerequisite path", () => {
    // a → b → c, and a → c directly: c still goes below b.
    expect(keys(roadmapTiers(nodes("a", "b", "c"), [edge("a", "c"), edge("a", "b"), edge("b", "c")]))).toEqual([["a"], ["b"], ["c"]]);
  });

  it("keeps the given order within a tier, with no edges at all", () => {
    expect(keys(roadmapTiers(nodes("x", "y", "z"), []))).toEqual([["x", "y", "z"]]);
  });

  it("ignores self-loops and edges naming unknown nodes", () => {
    expect(keys(roadmapTiers(nodes("a", "b"), [edge("a", "a"), edge("ghost", "b"), edge("a", "ghost")]))).toEqual([["a", "b"]]);
  });

  it("puts nodes on a cycle in one last tier instead of dropping them", () => {
    const tiers = roadmapTiers(nodes("a", "b", "c"), [edge("a", "b"), edge("b", "c"), edge("c", "b")]);
    expect(keys(tiers)).toEqual([["a"], ["b", "c"]]);
    expect(tiers.flat()).toHaveLength(3);
  });

  it("returns no tiers for no nodes", () => {
    expect(roadmapTiers([], [])).toEqual([]);
  });
});

describe("prerequisitesByNode", () => {
  it("lists each node's recommended prerequisites once, in the nodes' order", () => {
    const list = prerequisitesByNode(nodes("a", "b", "c"), [edge("b", "c"), edge("a", "c"), edge("a", "c"), edge("c", "c")]);
    expect(list.get("c")!.map((n) => n.nodeKey)).toEqual(["a", "b"]);
    expect(list.get("a")).toEqual([]);
  });
});
