const FAST_CHECK_MS = 3_000;
/** Every check is one of the 60 sheet reads a minute that the portal and all computers share. */
const SLOW_CHECK_MS = 10_000;
const FAST_PERIOD_MS = 60_000;
/** A little more than the bridge's own 10-minute limit for the working time of a command. */
export const GIVE_UP_MS = 11 * 60_000;
/** After that, how often to ask whether the agent still works or waits for an answer. */
export const WORK_CHECK_MS = 60_000;

/** A failed read says nothing about the agent. Longer than a minute, because the read limit is per minute. */
export const MAX_FAILING_MS = 2 * 60_000;

/** Slower after a failure too: it is often the read limit, and asking again uses up more of it. */
export const nextCheckMs = (elapsedMs: number, failing: boolean): number =>
  elapsedMs < FAST_PERIOD_MS && !failing ? FAST_CHECK_MS : SLOW_CHECK_MS;
