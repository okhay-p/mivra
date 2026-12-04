import { CreateRoadmapInput, UpdateRoadmapInput } from "@mivra/protocol";
import { tool } from "ai";
import type { Plugin, TurnContext } from "../runtime/capabilities.js";

const roadmapInterviewing = ({ sessionId, roadmaps }: TurnContext) =>
  roadmaps?.findRoadmapBySession(sessionId)?.activeVersion === 0;
const roadmapActive = ({ sessionId, roadmaps }: TurnContext) => (roadmaps?.findRoadmapBySession(sessionId)?.activeVersion ?? 0) > 0;

/**
 * Roadmaps (ADR-019): creates a validated branching DAG of 4-15 course-sized nodes at the end of a roadmap
 * session's domain-level placement interview, then lets the tutor change its unstarted nodes as new, undoable
 * versions. Never writes edges into ADR-014's concept graph.
 */
export const coreRoadmap: Plugin = {
  name: "core-roadmap",
  capabilities: ["tools"],
  setup(api) {
    api.registerTool(
      "create_roadmap",
      ({ sessionId, runId, roadmaps }) =>
        tool({
          description:
            "Roadmap placement interview only: create the learner's learning roadmap once the domain-level placement questions are answered (or skipped). This ends the interview; the roadmap is used straight away without asking the learner to approve it. Produce 4-15 course-sized nodes (e.g. \"Processes & scheduling\" or \"Build a toy shell\", never an entire discipline like \"Operating Systems\"), mixing `lessons` and `project` nodes where helpful. Express recommended ordering as directed prerequisite edges (`fromNodeKey` recommended before `toNodeKey`) forming an acyclic DAG with no self-loops or cycles. Include a concise structured `placementSummary` (background, target depth, preferred language) and a short 2-5 word `title`. Never writes edges into the concept graph.",
          inputSchema: CreateRoadmapInput,
          execute: async (input) => {
            if (!roadmaps) return { status: "rejected", reason: "Roadmaps are not available." };
            const roadmap = roadmaps.findRoadmapBySession(sessionId);
            if (!roadmap) return { status: "rejected", reason: "This session isn't a roadmap." };
            const created = roadmaps.createFirstVersion(roadmap.id, runId, input);
            if (!created.ok) return { status: "rejected", reason: created.reason };
            return {
              status: "created",
              version: created.version,
              nodes: created.nodes.length,
              edges: created.edges.length,
            };
          },
        }),
      { availableIn: roadmapInterviewing },
    );

    api.registerTool(
      "update_roadmap",
      ({ sessionId, runId, roadmaps }) =>
        tool({
          description:
            "Change the learner's roadmap, only because they asked you to: add, remove, split, merge, reorder or edit nodes and their prerequisite edges. Pass the whole new version: every node (4-15) and every edge. Keep each existing node's nodeKey; give new nodes new keys. Only nodes with status not_started can change: a started node must be passed exactly as it is in <roadmap_nodes> (title, goal, suggestedKind, conceptKeys) with the same prerequisites. Makes a new version the learner can undo, and shows them your reason. Never writes edges into the concept graph.",
          inputSchema: UpdateRoadmapInput,
          execute: async (input) => {
            if (!roadmaps) return { status: "rejected", reason: "Roadmaps are not available." };
            const roadmap = roadmaps.findRoadmapBySession(sessionId);
            if (!roadmap) return { status: "rejected", reason: "This session isn't a roadmap." };
            const changed = roadmaps.changeRoadmap(roadmap.id, { ...input, runId });
            if (!changed.ok) return { status: "rejected", reason: changed.reason };
            return { status: "changed", version: changed.version, changedNodeKeys: changed.changedNodeKeys, removedTitles: changed.removedTitles };
          },
        }),
      { availableIn: roadmapActive },
    );
  },
};
