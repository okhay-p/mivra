import {
  AlgorithmTraceSpec,
  CodeWalkthroughSpec,
  GraphSpec,
  MultipleChoiceAnswer,
  MultipleChoiceSpec,
  SetDiagramSpec,
  TableSpec,
  WorkedStepsSpec,
  artifactKinds,
  gradeMultipleChoice,
  toMultipleChoicePublic,
  type MultipleChoiceGrade,
} from "@mivra/protocol";
import type { Plugin } from "../runtime/capabilities.js";
import type { RunCases } from "../exercises/reference-check.js";
import { codeExerciseKindDefinition } from "./code-exercise.js";
import { compositionKindDefinition } from "./composition.js";
import { flashcardDeckKindDefinition } from "./flashcard-deck.js";
import { projectMilestoneKindDefinition } from "./project-milestone.js";

/**
 * First-party learning tools (ADR-006/007): the visualization kinds, the multiple_choice check and code
 * exercises, registered through the same API third-party plugins will use. `runCases` runs an exercise's
 * reference solution; tests may pass their own.
 */
export const createCoreLearning = ({ runCases }: { runCases?: RunCases } = {}): Plugin => ({
  name: "core-learning",
  capabilities: ["artifactKinds"],
  setup(api) {
    const trace = artifactKinds.algorithm_trace;
    api.registerArtifactKind({
      kind: "algorithm_trace",
      version: trace.version,
      toolName: trace.toolName,
      description: trace.description,
      spec: trace.input,
      toView: ({ id, createdAt, spec }) => ({
        id,
        createdAt: createdAt.toISOString(),
        kind: "algorithm_trace",
        version: 1,
        spec: AlgorithmTraceSpec.parse(spec),
      }),
    });

    // Explanatory only: no check, so stepping through it records no attempt or evidence.
    const walkthrough = artifactKinds.code_walkthrough;
    api.registerArtifactKind({
      kind: "code_walkthrough",
      version: walkthrough.version,
      toolName: walkthrough.toolName,
      description: walkthrough.description,
      spec: walkthrough.input,
      toView: ({ id, createdAt, spec }) => ({
        id,
        createdAt: createdAt.toISOString(),
        kind: "code_walkthrough",
        version: 1,
        spec: CodeWalkthroughSpec.parse(spec),
      }),
    });

    // Explanatory only, like the walkthrough: no check, so stepping records no attempt or evidence.
    api.registerArtifactKind(compositionKindDefinition);

    // Self-rated, never graded: no check, so its ratings stay out of attempts and evidence (Phase 3C).
    api.registerArtifactKind(flashcardDeckKindDefinition);

    const graph = artifactKinds.graph;
    api.registerArtifactKind({
      kind: "graph",
      version: graph.version,
      toolName: graph.toolName,
      description: graph.description,
      spec: graph.input,
      toView: ({ id, createdAt, spec }) => ({
        id,
        createdAt: createdAt.toISOString(),
        kind: "graph",
        version: 1,
        spec: GraphSpec.parse(spec),
      }),
    });

    const sets = artifactKinds.set_diagram;
    api.registerArtifactKind({
      kind: "set_diagram",
      version: sets.version,
      toolName: sets.toolName,
      description: sets.description,
      spec: sets.input,
      toView: ({ id, createdAt, spec }) => ({
        id,
        createdAt: createdAt.toISOString(),
        kind: "set_diagram",
        version: 1,
        spec: SetDiagramSpec.parse(spec),
      }),
    });

    const mc = artifactKinds.multiple_choice;
    api.registerArtifactKind({
      kind: "multiple_choice",
      version: mc.version,
      toolName: mc.toolName,
      description: mc.description,
      spec: mc.input,
      toView: ({ id, createdAt, spec, attempt }) => ({
        id,
        createdAt: createdAt.toISOString(),
        kind: "multiple_choice",
        version: 1,
        spec: toMultipleChoicePublic(MultipleChoiceSpec.parse(spec)),
        ...(attempt
          ? {
              latestAttempt: {
                answer: MultipleChoiceAnswer.parse(attempt.answer),
                grade: attempt.grade as MultipleChoiceGrade,
                createdAt: attempt.createdAt.toISOString(),
              },
            }
          : {}),
      }),
      check: {
        answer: MultipleChoiceAnswer,
        grade: (spec, answer) => {
          const grade = gradeMultipleChoice(MultipleChoiceSpec.parse(spec), MultipleChoiceAnswer.parse(answer));
          return { correct: grade.correct, grade };
        },
        concept: (spec) => MultipleChoiceSpec.parse(spec).concept,
        describeAttempt: (spec, attempt) => {
          if (!attempt) return { learnerResult: "not answered yet" };
          const { options } = MultipleChoiceSpec.parse(spec);
          const { optionIndex } = MultipleChoiceAnswer.parse(attempt.answer);
          return {
            learnerResult: attempt.correct ? "correct" : "incorrect",
            learnerChose: { optionIndex, text: options[optionIndex]?.text },
          };
        },
      },
    });

    const table = artifactKinds.table;
    api.registerArtifactKind({
      kind: "table",
      version: table.version,
      toolName: table.toolName,
      description: table.description,
      spec: table.input,
      toView: ({ id, createdAt, spec }) => ({
        id,
        createdAt: createdAt.toISOString(),
        kind: "table",
        version: 1,
        spec: TableSpec.parse(spec),
      }),
    });

    const worked = artifactKinds.worked_steps;
    api.registerArtifactKind({
      kind: "worked_steps",
      version: worked.version,
      toolName: worked.toolName,
      description: worked.description,
      spec: worked.input,
      toView: ({ id, createdAt, spec }) => ({
        id,
        createdAt: createdAt.toISOString(),
        kind: "worked_steps",
        version: 1,
        spec: WorkedStepsSpec.parse(spec),
      }),
    });

    // A check graded from what the learner's browser reports, against the reference's results (ADR-016).
    api.registerArtifactKind(codeExerciseKindDefinition(runCases));
    api.registerArtifactKind(projectMilestoneKindDefinition(runCases));
  },
});

export const coreLearning: Plugin = createCoreLearning();
