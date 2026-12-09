import { apiOk, withApiErrorHandling } from "@/lib/api-response";
import { wakeAllBackends } from "@/lib/wake-all";

export type { WakeAllResultEntry } from "@/lib/wake-all";

/** Same budget as the single-project wake route — see that route for why. */
export const maxDuration = 60;

export async function POST() {
  return withApiErrorHandling(async () => apiOk(await wakeAllBackends()));
}
