import { z } from "zod";

export const userIdSchema = z.string().regex(/^[1-9][0-9]*$/);
