import { integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { specs } from "./spec.table.js";
import { userIdColumn } from "./user-id.js";
import type { users } from "./user.table.js";
import type { specTaskAttempts } from "./spec-task-attempt.table.js";

export type SpecTaskCheck = {
  key: string;
  criterionIds: string[];
  label: string;
  method: { kind: "manual" } | { kind: "command"; command: string; args: string[]; cwd?: string | undefined };
};
export type SpecTask = {
  key: string;
  title: string;
  objective: string;
  dependsOn: string[];
  /** 设计文档章节引用；新计划必填（validateTaskPlan 强制），历史数据可缺省。 */
  designRef?: string | undefined;
  checks: SpecTaskCheck[];
};
export type SpecReview = { revision: number; sourceRevision?: number; reviewerId: string; reviewedAt: string; criteriaSource?: "design" };
export type SpecEvidence = {
  id: string;
  taskKey: string;
  checkKey: string;
  passed: boolean;
  source: "automatic" | "manual" | "carried";
  /** 产生或被用于登记此证据的 {@link specTaskAttempts.id}。 */
  attemptId?: string;
  toolOperationId?: string;
  fromRevision?: number;
  reviewedBy?: string;
  note?: string;
  createdBy: string;
  createdAt: string;
};
export const specRevisions = pgTable(
  "spec_revisions",
  {
    /** 此修订所属的 {@link specs.id}，删除 Spec 时一并清理。 */
    specId: uuid("spec_id").notNull().references(() => specs.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    requirementsMd: text("requirements_md").notNull().default(""),
    designMd: text("design_md"),
    taskPlan: jsonb("task_plan").$type<SpecTask[]>().notNull().default([]),
    reviews: jsonb("reviews").$type<Partial<Record<"requirements" | "design" | "tasks", SpecReview>>>().notNull().default({}),
    evidence: jsonb("evidence").$type<SpecEvidence[]>().notNull().default([]),
    acceptance: jsonb("acceptance").$type<{ reviewerId: string; acceptedAt: string; evidenceIds: string[] } | null>(),
    /** 创建此 Spec 修订的用户的 {@link users.id}。 */
    createdBy: userIdColumn("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.specId, table.revision] })],
);
