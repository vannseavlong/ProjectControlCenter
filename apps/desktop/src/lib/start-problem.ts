/** Why the runtime did not start, in words for the owner. */
export interface StartProblem {
  title: string;
  text: string;
  /** What helps: a new Google sign-in, or just another try. */
  fix: "sign_in" | "retry";
}

/** What Google answers when a saved sign-in has expired or was withdrawn. */
export const isSignInError = (error: string): boolean => /invalid_grant|invalid_rapt/.test(error);

/** Reads the log of the attempt that began at `since`. Null while nothing went wrong. Earlier failures don't count. */
export function startProblem(log: string, since: number): StartProblem | null {
  for (const line of log.split("\n").reverse()) {
    const entry = parse(line);
    if (!entry || !(Date.parse(entry.timestamp ?? "") >= since)) continue;
    if (entry.level !== "error" || !/exiting/.test(entry.message ?? "")) continue;
    return describe(entry.error ?? entry.message ?? "");
  }
  return null;
}

function parse(line: string): { timestamp?: string; level?: string; message?: string; error?: string } | null {
  try {
    const entry: unknown = JSON.parse(line);
    return typeof entry === "object" ? entry : null;
  } catch {
    return null; // Not everything in the log is from the runtime itself.
  }
}

function describe(error: string): StartProblem {
  if (isSignInError(error)) {
    return { title: "Sign in to Google again", text: "Your agents and projects are in your Google Sheet, and the saved sign-in has expired.", fix: "sign_in" };
  }
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|did not answer within/.test(error)) {
    return { title: "Can’t reach Google", text: "Check your internet connection, then try again.", fix: "retry" };
  }
  if (/already running/.test(error)) {
    return { title: "Agents are already running elsewhere", text: "Another agent-bridge runs on this Mac, maybe in a terminal. Stop it, then try again.", fix: "retry" };
  }
  return { title: "Your agents could not start", text: error, fix: "retry" };
}
