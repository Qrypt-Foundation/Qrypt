// The wallet's fee and settlement rules: what the service's terms allow, what a review says the fee costs, what a refusal
// tells the user, how a second transaction outbids one still waiting, and when a transaction is dropped for good.
import assert from "node:assert/strict";
import { test } from "node:test";
import { FINAL_BLOCKS, LATE_BLOCKS, SPONSOR_OFF, feeLine, outbid, parseTerms, refusal, standing } from "../app/src/lib/hegota/payment.ts";

const answer = {
  mode: "station",
  sponsor: "0x" + "ab".repeat(20),
  usdc: "0x" + "cd".repeat(20),
  usdcPerEth: "3000000000",
  maxFeeWei: "200000000000000",
  topUpFeeWei: "3000000000000",
};

test("the server decides the mode", () => {
  for (const mode of ["station", "pay", "off"] as const) assert.equal(parseTerms({ ...answer, mode })?.mode, mode);
  assert.deepEqual(parseTerms(answer), { ...answer, usdcPerEth: 3_000_000_000n, maxFeeWei: 200_000_000_000_000n, topUpFeeWei: 3_000_000_000_000n });
});

test("an answer that is not the service's terms gives none", () => {
  assert.equal(parseTerms(null), null);
  assert.equal(parseTerms({ error: "down" }), null);
  for (const bad of [{ mode: "both" }, { mode: undefined }, { usdcPerEth: "0" }, { usdcPerEth: 3000 }, { maxFeeWei: "0x10" }, { topUpFeeWei: "-1" }, { sponsor: "0x12" }, { usdc: null }])
    assert.equal(parseTerms({ ...answer, ...bad }), null, JSON.stringify(bad));
});

test("the fee line names every asset the fee is charged in", () => {
  assert.equal(feeLine({ maximumFee: 30_000_000_000_000n }), "Maximum network fee 0.00003 test ETH.");
  assert.equal(feeLine({ maximumFee: 0n, sponsorFee: 91_000n }), "Network fee 0.091 test USDC, repaid to Qrypt's gas sponsor. It is charged even if the rest fails.");
  assert.equal(
    feeLine({ maximumFee: 10_000_000_000_000n, sponsorFee: 60_000n }),
    "Network fee 0.06 test USDC, repaid to Qrypt's gas sponsor, and up to 0.00001 test ETH from this account. It is charged even if the rest fails.",
  );
});

test("every refusal leaves a way on", () => {
  for (const code of ["sponsor-cap", "sponsor-account-limit", "station-ip-limit"]) {
    const text = refusal(code, "The sponsor is out for today. Try again tomorrow.");
    assert(text.startsWith("The sponsor is out for today. Try again tomorrow. ") && text.includes("add test ETH"), text);
  }
  assert.equal(refusal("sponsor-off", "The gas station is off."), SPONSOR_OFF);
  assert.match(SPONSOR_OFF, /add test ETH/);
  assert.match(refusal(undefined, "repay below the shortfall"), /declined \(repay below the shortfall\).*Nothing was sent.*Review it again/);
  assert.match(refusal(), /unavailable.*Nothing was sent.*Try again/);
});

test("a transaction at a nonce already tried outbids it by more than a tenth, on the fee and the tip", () => {
  const now = { maxFeePerGas: 50_000_014n, priorityFeePerGas: 50_000_000n };
  const ofGas = (gas: bigint) => (fees: { maxFeePerGas: bigint }) => ({ tx: { maxFee: fees.maxFeePerGas * gas } });
  type Offer = { tx: { maxFee: bigint }; fees: typeof now };
  const tried = (o: Offer) => ({ ...o.fees, maxFee: o.tx.maxFee });
  const beats = (a: Offer, b: Offer) => a.tx.maxFee * 10n > b.tx.maxFee * 11n && a.fees.priorityFeePerGas * 10n > b.fees.priorityFeePerGas * 11n;
  const first = outbid(ofGas(600_000n), now, []);
  assert.deepEqual(first.fees, now);
  const second = outbid(ofGas(600_000n), now, [tried(first)]);
  assert(beats(second, first));
  assert(beats(outbid(ofGas(600_000n), now, [tried(first), tried(second)]), second), "it beats the highest one tried");
  const smaller = outbid(ofGas(450_000n), now, [tried(first)]);
  assert(beats(smaller, first), "a smaller transaction still offers a higher whole fee");
  const risen = { maxFeePerGas: 10n ** 12n, priorityFeePerGas: 10n ** 9n };
  assert.deepEqual(outbid(ofGas(600_000n), risen, [tried(first)]).fees, risen, "a price that already rose is enough");
  let last = first;
  for (let i = 0; i < 4; i++) last = outbid(ofGas(600_000n), now, [tried(last)]);
  assert(last.tx.maxFee * 2n <= first.tx.maxFee * 3n, "four replacements stay within what the station funds");
});

const sent = { status: "pending", nonce: "5", sent: 100 } as const;
test("a transaction without a receipt is delayed after enough blocks, not after enough minutes", () => {
  assert.equal(standing(sent, { block: 100, nonce: 5n }).status, "pending", "a chain that stands still ages nothing");
  assert.equal(standing(sent, { block: 100 + LATE_BLOCKS - 1, nonce: 5n }).status, "pending");
  assert.equal(standing(sent, { block: 100 + LATE_BLOCKS, nonce: 5n }).status, "delayed");
});

test("it is never dropped while its nonce is still open", () => {
  assert.equal(standing({ ...sent, status: "delayed" }, { block: 1_000_000, nonce: 5n }).status, "delayed");
});

test("it is dropped only once the nonce has been past it for a few blocks", () => {
  const seen = standing({ ...sent, status: "delayed" }, { block: 300, nonce: 6n });
  assert.deepEqual(seen, { status: "delayed", passed: 300 }, "its receipt may trail the nonce");
  assert.equal(standing({ ...sent, ...seen, status: "delayed" }, { block: 300 + FINAL_BLOCKS, nonce: 6n }).status, "dropped");
  assert.equal(standing({ ...sent, status: "delayed", passed: 300 }, { block: 310, nonce: 5n }).passed, undefined, "a node that fell back starts it over");
});
