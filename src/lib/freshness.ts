// "Latest wins" guard for refetches racing local writes.
//
// Every read takes a token when it starts. A read may only be applied if no
// newer read has already been applied AND no authoritative local write (e.g.
// an RPC result) landed after the read started — otherwise an old response
// could roll the screen back to stale numbers.

export type ReadToken = { seq: number; epoch: number };

export function createFreshnessGate() {
  let issued = 0;
  let applied = 0;
  let epoch = 0;

  return {
    begin(): ReadToken {
      issued += 1;
      return { seq: issued, epoch };
    },
    /** True (and records the read as applied) when the response is still current. */
    tryApply(token: ReadToken): boolean {
      if (token.seq <= applied || token.epoch !== epoch) return false;
      applied = token.seq;
      return true;
    },
    /** Call when applying data from a write; invalidates reads already in flight. */
    markLocalWrite() {
      epoch += 1;
    },
  };
}
