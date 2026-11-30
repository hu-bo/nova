import { Pool } from "pg";
import { createDatabase } from "../../database/index.ts";
import { createRunService } from "../../src/modules/runs/run.service.ts";
const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
try {
  const response = await createRunService(createDatabase(pool)).respond(process.argv[2], process.argv[3], "1", 1, {
    kind: "approval",
    decision: "allow",
    scope: "once",
  });
  process.stdout.write(JSON.stringify(response));
} finally {
  await pool.end();
}
