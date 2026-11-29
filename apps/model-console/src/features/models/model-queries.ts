import { queryOptions } from "@tanstack/react-query";
import { listModels, listProviderUpstreamModels } from "@/api/client";

export const modelKeys = { all: ["model-config", "models"] as const };

export function modelQueryOptions() {
  return queryOptions({ queryKey: modelKeys.all, queryFn: ({ signal }) => listModels({ signal }) });
}

export function upstreamModelQueryOptions(providerId: string | null) {
  return queryOptions({
    queryKey: ["model-config", "providers", providerId ?? "", "upstream-models"] as const,
    queryFn: ({ signal }) => listProviderUpstreamModels(providerId ?? "", { signal }),
    enabled: providerId !== null,
  });
}
