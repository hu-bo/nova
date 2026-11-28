import { customType } from "drizzle-orm/pg-core";

// Keep bigint user IDs exact and JSON-safe across the API boundary.
export const userIdColumn = customType<{ data: string; driverData: string }>({
  dataType: () => "bigint",
});
