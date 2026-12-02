import { queryOptions } from "@tanstack/react-query";
import { listProviders, listProviderConnections } from "@/api/client";

export const providerKeys = { all: ["model-config", "providers"] as const };
export function providerConnectionQueryOptions() {
  return queryOptions({
    queryKey: ["model-config", "connections"],
    queryFn: ({ signal }) => listProviderConnections({ signal }),
    staleTime: Infinity,
  });
}
export function providerQueryOptions() {
  return queryOptions({ queryKey: providerKeys.all, queryFn: ({ signal }) => listProviders({ signal }) });
}
