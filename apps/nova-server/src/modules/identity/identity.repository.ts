import { eq } from "drizzle-orm";
import { users } from "../../../database/index.js";
import type { Database } from "../../../database/index.js";
import type { VerifiedIdentity } from "./auth-service.js";

export function createIdentityRepository(db: Database) {
  return {
    async resolveDevUser(key: string) {
      // Exceed the Auth Service ID limit so external identities cannot match development accounts.
      const identityId = "dev:".repeat(65) + key.toLowerCase();
      const [user] = await db
        .insert(users)
        .values({ identityId, active: false })
        .onConflictDoUpdate({ target: users.identityId, set: { identityId } })
        .returning({ id: users.id });
      if (!user) throw new Error("Development user was not persisted");
      return user.id.toString();
    },
    async upsert(identity: VerifiedIdentity) {
      const [existing] = await db
        .select({ id: users.id, active: users.active, displayName: users.displayName })
        .from(users)
        .where(eq(users.identityId, identity.identityId));
      if (existing && existing.displayName === identity.displayName) {
        return { id: existing.id, active: existing.active };
      }
      const [user] = await db
        .insert(users)
        .values({
          identityId: identity.identityId,
          displayName: identity.displayName,
        })
        .onConflictDoUpdate({
          target: users.identityId,
          // Local account suspension is independent from profile synchronization.
          set: { displayName: identity.displayName },
        })
        .returning({ id: users.id, active: users.active });
      if (!user) throw new Error("Identity projection was not persisted");
      return user;
    },
  };
}
