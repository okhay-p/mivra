/**
 * Layered topological tiers for a roadmap (ADR-019): each node sits one tier below its deepest recommended
 * prerequisite, so every prerequisite renders above the nodes that build on it. Nodes keep their given order within a
 * tier. Edges naming unknown nodes or pointing at themselves are ignored; if the graph somehow holds a cycle (the
 * server rejects them), the nodes on it are placed in one last tier rather than dropped.
 */
export function roadmapTiers<N extends { nodeKey: string }>(nodes: readonly N[], edges: readonly { fromNodeKey: string; toNodeKey: string }[]): N[][] {
  const known = new Set(nodes.map((n) => n.nodeKey));
  const prerequisites = new Map<string, Set<string>>(nodes.map((n) => [n.nodeKey, new Set()]));
  for (const { fromNodeKey: from, toNodeKey: to } of edges) {
    if (from === to || !known.has(from) || !known.has(to)) continue;
    prerequisites.get(to)!.add(from);
  }

  const depth = new Map<string, number>();
  // Kahn-style passes: a node is placed once all its prerequisites are.
  let remaining = nodes.map((n) => n.nodeKey);
  while (remaining.length > 0) {
    const next: string[] = [];
    let placed = false;
    for (const key of remaining) {
      const before = [...prerequisites.get(key)!];
      if (before.every((p) => depth.has(p))) {
        depth.set(key, before.reduce((d, p) => Math.max(d, depth.get(p)! + 1), 0));
        placed = true;
      } else next.push(key);
    }
    if (!placed) {
      const last = Math.max(-1, ...depth.values()) + 1;
      for (const key of next) depth.set(key, last);
      break;
    }
    remaining = next;
  }

  const tiers: N[][] = [];
  for (const node of nodes) {
    const d = depth.get(node.nodeKey)!;
    (tiers[d] ??= []).push(node);
  }
  return tiers.filter(Boolean);
}

/** The recommended prerequisites of each node, by key, in the nodes' order. */
export function prerequisitesByNode<N extends { nodeKey: string }>(nodes: readonly N[], edges: readonly { fromNodeKey: string; toNodeKey: string }[]): Map<string, N[]> {
  const byKey = new Map(nodes.map((n) => [n.nodeKey, n]));
  const result = new Map<string, N[]>(nodes.map((n) => [n.nodeKey, []]));
  const order = new Map(nodes.map((n, i) => [n.nodeKey, i]));
  for (const { fromNodeKey: from, toNodeKey: to } of edges) {
    const prerequisite = byKey.get(from);
    const list = result.get(to);
    if (!prerequisite || !list || from === to || list.includes(prerequisite)) continue;
    list.push(prerequisite);
  }
  for (const list of result.values()) list.sort((a, b) => order.get(a.nodeKey)! - order.get(b.nodeKey)!);
  return result;
}
