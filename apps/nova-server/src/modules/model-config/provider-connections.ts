import { z } from "zod";
import { modelConnections, connectionTypeSchema } from "@nova/model-provider";
export const providerConnectionSchema = z.object({
  id: connectionTypeSchema,
  label: z.string(),
  defaultBaseURL: z.string().url(),
});
export const providerConnections = providerConnectionSchema.array().parse(Object.values(modelConnections));
