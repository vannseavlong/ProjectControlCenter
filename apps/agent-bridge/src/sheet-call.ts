import { dropPendingReads } from "@pcc/db";
import { config } from "./config";

/**
 * Limits how long a sheet request may take. The Google client has no limit of its own, and one
 * request that never answers would stop the bridge. `tabs` are the ones it reads: lsdb shares a
 * running read, so without dropping it every later read would wait on the same dead request.
 */
export async function sheetCall<T>(tabs: string[], call: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      tabs.forEach(dropPendingReads);
      reject(new Error(`the sheet did not answer within ${config.sheetTimeoutMs} ms`));
    }, config.sheetTimeoutMs);
  });
  try {
    return await Promise.race([call(), limit]);
  } finally {
    clearTimeout(timer);
  }
}
