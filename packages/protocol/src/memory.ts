import { z } from "zod";

/** Memory entries are the model's inferences about the learner, kept apart from graded evidence (ADR-009). */

/** `known` records prior knowledge claimed from imported notes (ADR-014) or a learner roadmap assertion (ADR-019), ranked below graded evidence. */
export const MemoryKind = z.enum(["goal", "preference", "misconception", "known"]);
export type MemoryKind = z.infer<typeof MemoryKind>;

/** What the remember tool can write in chat. Only distilling imported notes writes `known`. */
export const RememberKind = z.enum(["goal", "preference", "misconception"]);

export const MemoryText = z.string().trim().min(1).max(300);

/** The input of the remember tool. Source, timestamps and basis are set by the server, not the model. */
export const RememberInput = z
  .object({
    kind: RememberKind.describe("goal = what they want to learn or do; preference = how they like to learn; misconception = something they believe that is wrong."),
    text: MemoryText.describe("One short sentence about the learner. Never include the answer to a check they haven't answered."),
    concept: z.string().trim().min(1).max(80).optional().describe("Required for a misconception: the concept it is about. Use the exact name from the check or from their record, so it can be linked to their answers."),
    replaces: z.string().min(1).optional().describe("The id of a known memory this one corrects or updates."),
  })
  .strict()
  .superRefine((input, ctx) => {
    // Without a concept a misconception can't be linked to a wrong answer (ADR-009).
    if (input.kind === "misconception" && !input.concept) {
      ctx.addIssue({ code: "custom", path: ["concept"], message: "A misconception needs a concept" });
    }
  });
export type RememberInput = z.infer<typeof RememberInput>;

/** Short provenance tag naming the external agent or CLI that authored an entry (ADR-021), e.g. "hermes" or "cli". */
export const ExternalSource = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v), "Source label must not contain control characters");
export type ExternalSource = z.infer<typeof ExternalSource>;

/** Body of POST /memories: a memory recorded from outside chat (e.g. CLI or an external agent, ADR-021). */
export const CreateMemoryInput = z
  .object({
    kind: MemoryKind.describe(
      "goal = what they want to learn or do; preference = how they like to learn; misconception = something they believe that is wrong; known = prior knowledge observed outside Mivra (ranked below graded evidence).",
    ),
    text: MemoryText.describe("One short sentence about the learner."),
    concept: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .optional()
      .describe("Required for a misconception: the concept it is about. Optional for known/goal/preference."),
    replaces: z.string().trim().min(1).optional().describe("The id of an active memory this one corrects or updates."),
    authoredBy: ExternalSource.optional().describe('Optional source label shown in Mivra, e.g. "hermes" or "cli".'),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.kind === "misconception" && !input.concept) {
      ctx.addIssue({ code: "custom", path: ["concept"], message: "A misconception needs a concept" });
    }
  });
export type CreateMemoryInput = z.infer<typeof CreateMemoryInput>;

/** How a memory is supported: a graded wrong answer, only something said in chat, the learner's imported notes, a direct learner assertion (e.g. marking a roadmap node known), or an external agent/CLI (ADR-021). */
export const MemoryBasis = z.enum(["wrong_answer", "chat", "import", "learner", "external"]);
export type MemoryBasis = z.infer<typeof MemoryBasis>;

/**
 * A memory as the learner sees it in the memory panel. A memory written while a check was unanswered
 * could give that check's answer away, so until the check is answered it is `held`, without its content.
 */
export const MemoryView = z
  .object({
    id: z.string(),
    kind: MemoryKind,
    held: z.boolean(),
    text: z.string().nullable(),
    concept: z.string().nullable(),
    basis: MemoryBasis.nullable(),
    /** For basis `import`, the note it was drawn from. Null otherwise, and while held. */
    source: z.object({ noteId: z.string(), importId: z.string(), importName: z.string(), path: z.string(), title: z.string() }).strict().nullable(),
    /** Optional provenance tag for externally authored memories (ADR-021), e.g. "hermes". Null while held or unset. */
    authoredBy: z.string().nullable().optional(),
    createdAt: z.string().datetime(),
    editedAt: z.string().datetime().nullable(),
  })
  .strict();
export type MemoryView = z.infer<typeof MemoryView>;

export const MemoryEdit = z.object({ text: MemoryText }).strict();

/** Which memories a bulk delete removes: for now, everything drawn from imported notes. */
export const MemoryBulkDelete = z.object({ basis: z.literal("import") }).strict();
