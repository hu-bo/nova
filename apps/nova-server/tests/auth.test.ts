import assert from "node:assert/strict";
import test from "node:test";
import { DEV_LOCAL_USER_ID, DEV_MOCK_ACCESS_TOKEN, DEV_MOCK_USER } from "@nova/agent-ui-contracts/dev-auth";
import { createDevIdentityVerifier } from "../src/modules/identity/identity.service.js";

test("dev_mock resolves the shared development token to a local admin principal", async () => {
  const verifier = createDevIdentityVerifier({
    async resolveDevUser(key) {
      assert.equal(key, DEV_LOCAL_USER_ID);
      return "42";
    },
  });

  assert.deepEqual(await verifier.verifyAccessToken(DEV_MOCK_ACCESS_TOKEN), {
    identityId: DEV_MOCK_USER.casdoorId,
    localUserId: "42",
    roles: ["admin"],
  });
});
