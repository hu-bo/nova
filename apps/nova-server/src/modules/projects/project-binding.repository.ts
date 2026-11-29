import { createScope, defineRepository } from "../../shared/scope.js";
import { and, eq, isNull } from "drizzle-orm";
import { projectBindings, projects, type Database } from "../../../database/index.js";

export const projectBindingRepository = defineRepository(({ db, requireTransaction }) => {
  const owned = (id: string, owner: string) =>
    and(eq(projects.id, id), eq(projects.ownerUserId, owner), isNull(projects.deletedAt));
  return {
    async findProject(id: string, owner: string) {
      const [row] = await db.select({ id: projects.id }).from(projects).where(owned(id, owner));
      return row;
    },
    async lockProject(id: string, owner: string) {
      requireTransaction();
      const [row] = await db.select({ id: projects.id }).from(projects).where(owned(id, owner)).for("update");
      return row;
    },
    async current(id: string) {
      const [row] = await db
        .select()
        .from(projectBindings)
        .where(and(eq(projectBindings.projectId, id), isNull(projectBindings.invalidatedAt)))
        .limit(1);
      return row;
    },
    async listLocalSkillProjects(input: { ownerUserId: string; runnerId: string; workspaceId: string; canonicalCwd: string }) {
      return db
        .select({ projectId: projects.id })
        .from(projectBindings)
        .innerJoin(projects, and(eq(projects.id, projectBindings.projectId), eq(projects.ownerUserId, input.ownerUserId)))
        .where(
          and(
            eq(projectBindings.runnerId, input.runnerId),
            eq(projectBindings.workspaceId, input.workspaceId),
            eq(projectBindings.canonicalCwd, input.canonicalCwd),
            isNull(projectBindings.invalidatedAt),
            isNull(projects.deletedAt),
          ),
        );
    },
    async invalidate(id: string) {
      await db
        .update(projectBindings)
        .set({ invalidatedAt: new Date() })
        .where(and(eq(projectBindings.projectId, id), isNull(projectBindings.invalidatedAt)));
    },
    async insert(input: typeof projectBindings.$inferInsert) {
      const [row] = await db.insert(projectBindings).values(input).returning();
      return row;
    },
    async touchProject(id: string) {
      await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, id));
    },
  };
});
export function createProjectBindingRepository(db: Database) {
  return createScope(db).get(projectBindingRepository);
}
export type ProjectBindingRepository = ReturnType<typeof createProjectBindingRepository>;
