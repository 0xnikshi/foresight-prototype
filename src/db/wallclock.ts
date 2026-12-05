/**
 * Wall-clock time for audit timestamps (change_log.at, assignment_events.at,
 * rule_versions.recorded_at, rules.deleted_at).
 *
 * This is separate from the *system date* (system_state.clock), which is the
 * business "today" that policies resolve against. In normal running this is
 * just the real time. The seed overrides it while it replays the sample
 * company's history, so that a change made "in 2021" is stamped 2021 in the
 * audit trail instead of the moment the server started.
 */
let source: () => string = () => new Date().toISOString();

export const nowISO = (): string => source();

/** Run `fn` with the wall clock replaced by `clock`, restoring it afterwards. */
export function withWallClock<T>(clock: () => string, fn: () => T): T {
  const prev = source;
  source = clock;
  try {
    return fn();
  } finally {
    source = prev;
  }
}
