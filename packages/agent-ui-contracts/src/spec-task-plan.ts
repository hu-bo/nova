import { z } from "zod";

export const taskCheckSchema = z
  .object({
    key: z.string().regex(/^[A-Z][A-Z0-9_-]{0,31}$/),
    criterionIds: z.array(z.string().regex(/^AC-\d{2,}$/)).max(50),
    label: z.string().trim().min(1).max(200),
    method: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("manual") }).strict(),
      z
        .object({
          kind: z.literal("command"),
          command: z.string().trim().min(1).max(256),
          args: z.array(z.string().max(1024)).max(64),
          cwd: z.string().max(1024).optional(),
        })
        .strict(),
    ]),
  })
  .strict();
export const taskSchema = z
  .object({
    key: z.string().regex(/^T-\d{2,}$/),
    title: z.string().trim().min(1).max(200),
    objective: z.string().trim().min(1).max(4000),
    dependsOn: z.array(z.string().regex(/^T-\d{2,}$/)).max(50),
    /** 历史数据可缺省；新任务计划评审时要求填写设计文档章节引用。 */
    designRef: z.string().trim().min(1).max(200).optional(),
    checks: z.array(taskCheckSchema).min(1).max(10),
  })
  .strict();
export const taskPlanSchema = z.array(taskSchema).max(50);
export type SpecTask = z.infer<typeof taskSchema>;
export type SpecTaskCheck = z.infer<typeof taskCheckSchema>;
