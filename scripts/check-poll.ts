// An hour of an open wallet against a chain with 12-second slots, by a made-up clock: when it reads, how often, and how soon
// after a block. The wallet's own rule (app/src/lib/wallet/poll.ts) decides every wait.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BLOCK_MS, untilNext, type LastRead } from "../app/src/lib/wallet/poll.ts";

const HOUR = 3_600_000;
type Case = { pending?: boolean; takes?: number; ahead?: number; made?: (slot: number) => boolean; fails?: (now: number) => boolean; jitter?: () => number };
/** Reads of one hour: when each was asked, and how long each block could be read before a read that shows it ended. */
function hour({ pending = false, takes = 300, ahead = 0, made = () => true, fails = () => false, jitter = Math.random }: Case) {
  const read: LastRead = { asked: 0, misses: 0, pending };
  const asked: number[] = [];
  const delays: number[] = [];
  let shown = 0;
  // A wallet opens at any moment of a slot.
  let now = Math.random() * BLOCK_MS + 10 * BLOCK_MS;
  const end = now + HOUR;
  while (now < end) {
    asked.push(now);
    read.asked = now + ahead;
    let slot = Math.floor((now - 1_400) / BLOCK_MS);
    while (!made(slot)) slot--;
    const failed = fails(now);
    now += takes;
    if (failed) read.misses++;
    else {
      const block = slot * BLOCK_MS + ahead;
      read.misses = read.block !== undefined && block - read.block < BLOCK_MS / 2 ? read.misses + 1 : 0;
      read.block = block;
      for (let s = shown && shown + 1; s && s <= slot; s++) if (made(s)) delays.push(now - s * BLOCK_MS - 1_400);
      shown = slot;
    }
    now += untilNext(read, now + ahead, jitter());
  }
  return { reads: asked.length, asked, delay: delays.reduce((a, b) => a + b, 0) / delays.length, worst: Math.max(...delays) };
}
const PER_HOUR = HOUR / BLOCK_MS;

test("one read a block, soon after the block", () => {
  for (const pending of [false, true]) {
    const h = hour({ pending });
    assert(h.reads <= PER_HOUR + 2, h.reads + " reads");
    assert(h.worst < (pending ? 2_500 : 5_500), h.worst + " ms");
  }
});
test("a slot without a block costs one more read, and only while something waits", () => {
  const made = (slot: number) => slot % 10 !== 0;
  assert(hour({ made }).reads <= PER_HOUR + 2);
  const { reads } = hour({ made, pending: true });
  assert(reads > PER_HOUR && reads <= PER_HOUR * 1.1 + 2, reads + " reads");
});
test("a chain that stops, or a site that fails, is asked less and less", () => {
  for (const pending of [false, true]) {
    const stopped = hour({ pending, made: (slot) => slot < 15 });
    assert(stopped.reads < PER_HOUR / 2, stopped.reads + " reads");
    assert(hour({ pending, fails: () => true }).reads < PER_HOUR / 2);
    assert(hour({ pending, fails: () => true, takes: 15_000 }).reads < PER_HOUR / 2);
  }
});
test("a read slower than a block is followed by the next one, never joined by it", () => {
  const { asked } = hour({ takes: 13_000 });
  assert(asked.length > 200 && asked.every((t, i) => !i || t - asked[i - 1] >= 13_000));
});
test("a clock that is wrong, and that nothing corrects, does not make it spin", () => {
  for (const seconds of [-300, -65, -7, 7, 65, 300]) {
    // The block's own time reaches the wallet as the chain gave it, so the clock's error stays in.
    const read: LastRead = { asked: 0, misses: 0, pending: true };
    let now = 1_000_000;
    let reads = 0;
    for (const end = now + HOUR; now < end; reads++) {
      const block = Math.floor((now - 1_400) / BLOCK_MS) * BLOCK_MS;
      read.asked = now + seconds * 1000;
      read.misses = block - (read.block ?? 0) < BLOCK_MS / 2 ? read.misses + 1 : 0;
      read.block = block;
      now += 300 + untilNext(read, now + 300 + seconds * 1000);
    }
    assert(reads <= 2 * PER_HOUR + 2, seconds + " s off: " + reads + " reads");
  }
});
test("wallets that see the same block do not all ask at once", () => {
  const waits = Array.from({ length: 500 }, () => untilNext({ asked: 2_000, block: 0, misses: 0, pending: false }, 3_000));
  assert(Math.max(...waits) - Math.min(...waits) > 3_500);
});
