import { readPollingDataFromRedis, refreshPollingDataForPod } from "../polling/state";
import type { PollingResponse } from "../polling/schema";

export type PodSocketState = PollingResponse;

export async function buildPodSocketState(
  podId: string,
  options: { forceRefresh?: boolean } = {}
): Promise<PodSocketState> {
  return options.forceRefresh
    ? await refreshPollingDataForPod(podId)
    : ((await readPollingDataFromRedis(podId)) ?? (await refreshPollingDataForPod(podId)));
}
