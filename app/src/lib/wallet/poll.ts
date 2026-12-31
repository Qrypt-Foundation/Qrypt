/** When an open wallet reads the chain again. Pure, so Node tests run it as is. */
export const BLOCK_MS = 12_000
/** How long after its timestamp a block can be read: devnet-1 took 1.0 to 1.8 s. */
const SEEN_MS = 2_000
/** One more look at a block that was not there yet, while a transaction waits for it. That ends after five minutes. */
const RETRY_MS = 2_500
/** Reads in a row without a new block, after which every third block is enough. */
const STALLED = 5

export type LastRead = {
  /** When it was asked for. */
  asked: number
  /** When the newest block was made, by this device's clock. Unset until a read works. */
  block?: number
  /** Reads in a row that failed or found no newer block. */
  misses: number
  /** A transaction waits for the next block. */
  pending: boolean
}

/**
 * How long to wait, at `now`, for the block after the one last read: until just after it is due, and never less than a
 * block between two reads that found nothing, but for the one retry. The jitter keeps wallets from all asking at once.
 */
export function untilNext({ asked, block, misses, pending }: LastRead, now: number, random = Math.random()) {
  const jitter = random * (pending ? 1_000 : 4_000)
  const blocks = misses < STALLED ? 1 : 3
  if (block === undefined) return Math.min(Math.max(asked + blocks * BLOCK_MS - now, 0), blocks * BLOCK_MS) + jitter
  const due = block + BLOCK_MS + SEEN_MS
  const late = now - due
  // A clock that is behind the chain's puts the next block far off.
  if (late < 0) return Math.min(-late, BLOCK_MS + SEEN_MS) + jitter
  // It came due while the last read was under way.
  if (asked < due) return jitter
  if (pending && misses > 0 && asked - due < RETRY_MS) return RETRY_MS
  return blocks * BLOCK_MS - (late % BLOCK_MS) + jitter
}
