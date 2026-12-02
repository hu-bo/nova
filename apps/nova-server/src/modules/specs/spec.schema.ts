import { z } from "zod";
import { configurationSchema, conversationIdSchema, pendingInputIdSchema, runIdSchema } from "@nova/agent-ui-contracts";
import { taskPlanSchema } from "@nova/agent-ui-contracts/spec";
export { taskCheckSchema, taskSchema, taskPlanSchema } from "@nova/agent-ui-contracts/spec";
import type { SpecTask } from "../../../database/schema/spec-revision.table.js";
import { userIdSchema } from "../../shared/user-id.schema.js";

const text = (max: number) => z.string().max(max);
export const specStageSchema = z.enum(["requirements", "design", "tasks"]);
export const specParamsSchema = z.object({ projectId: z.uuid(), specId: z.uuid() }).strict();
export const projectParamsSchema = z.object({ projectId: z.uuid() }).strict();
export const revisionQuerySchema = z.object({ revision: z.coerce.number().int().positive().optional() }).strict();
export const listQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().max(256).optional() }).strict();
const specModelConfigurationSchema = z.object({ backendId: z.string().min(1), modelId: z.uuid().nullable(), reasoningEffort: configurationSchema.shape.reasoningEffort }).strict();
export const createSpecSchema = z.object({
  title: z.string().trim().min(1).max(200), brief: text(131072),
  startGeneration: z.boolean().optional(), configuration: specModelConfigurationSchema.optional(),
}).strict().refine((input) => !input.startGeneration || input.brief.trim().length > 0, "Initial Spec query must not be empty");
export type CreateSpecInput = z.infer<typeof createSpecSchema>;
export const saveDraftSchema = z.object({ expectedRevision: z.number().int().positive(), stage: specStageSchema, content: z.union([text(131072), taskPlanSchema]) }).strict();
export const reviewSchema = z.object({ expectedRevision: z.number().int().positive() }).strict();
export const generationSchema = z.object({ expectedRevision: z.number().int().positive(), stage: z.enum(["requirements", "design", "tasks"]), instruction: z.string().max(4000).optional(), configuration: specModelConfigurationSchema.optional() }).strict();
export const taskAttemptSchema = z.object({ expectedRevision: z.number().int().positive(), configuration: specModelConfigurationSchema.optional() }).strict();
export const evidenceSchema = z.object({
  expectedRevision: z.number().int().positive(), evidenceId: z.uuid(), taskKey: z.string().regex(/^T-\d{2,}$/), checkKey: z.string().regex(/^[A-Z][A-Z0-9_-]{0,31}$/),
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("manual"), attemptId: z.uuid(), passed: z.boolean(), note: z.string().max(2000) }).strict(),
    z.object({ kind: z.literal("carried"), revision: z.number().int().positive(), evidenceId: z.uuid(), note: z.string().trim().min(1).max(2000) }).strict(),
  ]),
}).strict();
export type RecordEvidenceInput = z.infer<typeof evidenceSchema>;
export const attemptQuerySchema = z.object({ revision: z.coerce.number().int().positive(), taskKey: z.string().optional(), cursor: z.string().optional() }).strict();
export const specIdempotencyHeader = z.object({ "idempotency-key": z.string().trim().min(1).max(128) }).passthrough();

export const taskStatusSchema = z.enum(["not_started", "queued", "running", "waiting", "passed", "needs_verification", "failed", "cancelled", "timed_out"]);
export const evidenceViewSchema = z.object({ id: z.uuid(), taskKey: z.string(), checkKey: z.string(), passed: z.boolean(), source: z.enum(["automatic", "manual", "carried"]), attemptId: z.uuid().optional(), toolOperationId: z.string().optional(), fromRevision: z.number().optional(), reviewedBy: userIdSchema.optional(), note: z.string().optional(), createdBy: userIdSchema, createdAt: z.iso.datetime() }).strict();
const specReviewSchema = z.object({ revision: z.number(), sourceRevision: z.number().optional(), reviewerId: userIdSchema, reviewedAt: z.iso.datetime(), criteriaSource: z.literal("design").optional() });
export const specSnapshotSchema = z.object({
  id: z.uuid(), projectId: z.uuid(), conversationId: conversationIdSchema, title: z.string(), currentRevision: z.number().int().positive(), revision: z.number().int().positive(), requirementsMd: z.string(), designMd: z.string().nullable(), taskPlan: taskPlanSchema, reviews: z.record(z.string(), specReviewSchema).default({}), evidence: z.array(evidenceViewSchema), acceptance: z.object({ reviewerId: userIdSchema, acceptedAt: z.iso.datetime(), revision: z.number(), evidenceIds: z.array(z.uuid()) }).nullable(), tasks: z.array(z.object({ key: z.string(), status: taskStatusSchema, attemptId: z.uuid().nullable(), runId: runIdSchema.nullable() }).strict()), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), history: z.array(z.object({ revision: z.number(), createdAt: z.iso.datetime(), createdBy: userIdSchema })),
}).strict();
export const specListSchema = z.object({ items: z.array(z.object({ id: z.uuid(), projectId: z.uuid(), title: z.string(), currentRevision: z.number(), conversationId: conversationIdSchema, updatedAt: z.iso.datetime() })), nextCursor: z.string().nullable() }).strict();
export const attemptListSchema = z.object({ items: z.array(z.object({ id: z.uuid(), revision: z.number(), taskKey: z.string(), pendingInputId: pendingInputIdSchema, requestKey: z.string(), createdAt: z.iso.datetime(), releasedAt: z.iso.datetime().nullable(), runId: runIdSchema.nullable(), runState: z.string().nullable() })), nextCursor: z.string().nullable() }).strict();
export const receiptSchema = z.object({ pendingInputId: pendingInputIdSchema, attemptId: z.uuid().optional(), runId: runIdSchema.nullable() }).strict();
export const exportSchema = z.object({ revision: z.number(), files: z.array(z.object({ name: z.string(), content: z.string() })) }).strict();
export const asTaskPlan = (value: unknown): SpecTask[] => taskPlanSchema.parse(value);
