// Which form of sponsorship the wallet picks, and when a refused send moves it to the gas station.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_STATION,
  STATION_STICKY_MS,
  chooseSponsorship,
  parseTerms,
  refusesSponsorFrame,
  topUpFor,
} from "../app/src/lib/hegota/payment.ts";

const now = 1_800_000_000_000;
const on = parseTerms({ station: { enabled: true } });

test("the sponsor's pay frame by default", () => {
  assert.equal(chooseSponsorship({ now }), "sponsor");
  assert.equal(chooseSponsorship({ now, terms: parseTerms({ mode: "sponsor" }) }), "sponsor");
});

test("a build or device flag, or the service's terms, force the gas station", () => {
  assert.equal(chooseSponsorship({ now, forced: true }), "station");
  assert.equal(chooseSponsorship({ now, terms: parseTerms({ mode: "station", station: { enabled: true } }) }), "station");
});

test("a refused sponsor frame keeps the device on the station for an hour, then it tries again", () => {
  assert.equal(chooseSponsorship({ now, terms: on, refusedAt: now - 1000 }), "station");
  assert.equal(chooseSponsorship({ now, terms: on, refusedAt: now - STATION_STICKY_MS - 1 }), "sponsor");
});

test("with the station off, nothing but a test flag moves the wallet off the sponsor", () => {
  const off = parseTerms({ mode: "station", station: { enabled: false } });
  assert.equal(chooseSponsorship({ now, terms: off, refusedAt: now - 1000 }), "sponsor");
  assert.equal(chooseSponsorship({ now, refusedAt: now - 1000 }), "sponsor");
});

test("only a refusal of the transaction's shape counts, not its nonce or price", () => {
  assert(refusesSponsorFrame("frame transaction rejected: paymaster not allowed"));
  assert(refusesSponsorFrame("unsupported validation prefix"));
  for (const r of ["nonce too low", "nonce too high", "already known", "replacement transaction underpriced", "transaction underpriced"])
    assert(!refusesSponsorFrame(r), r);
});

test("terms: station amounts as decimal strings, defaults otherwise", () => {
  assert.deepEqual(parseTerms({ maxFeeWei: "200", station: { enabled: true, topUpWei: "5", belowWei: "2" } }), {
    mode: undefined,
    maxFeeWei: 200n,
    station: { enabled: true, topUpWei: 5n, belowWei: 2n },
  });
  assert.deepEqual(parseTerms(null), { mode: undefined, station: DEFAULT_STATION });
  assert.deepEqual(parseTerms({ mode: "both", station: { topUpWei: "0x10", belowWei: 3 } }), { mode: undefined, station: DEFAULT_STATION });
});

test("the station tops up only accounts below its threshold", () => {
  assert.equal(topUpFor(0n, DEFAULT_STATION), DEFAULT_STATION.topUpWei);
  assert.equal(topUpFor(DEFAULT_STATION.belowWei, DEFAULT_STATION), 0n);
});
