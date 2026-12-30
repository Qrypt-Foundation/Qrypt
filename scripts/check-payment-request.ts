import assert from "node:assert/strict";
import { getAddress } from "viem";
import { deployment } from "../packages/protocol/src/deployment.ts";
import { network } from "../packages/protocol/src/networks.ts";
import { parsePaymentRequest, payLink } from "../app/src/lib/payment-request.ts";

/** What a scanned QR or opened link turns into. Run: pnpm test:pay-request */
const A = "0x000000000000000000000000000000000000dEaD";
const T = deployment.usdc.toLowerCase();
const C = network.chainId;

assert.deepEqual(parsePaymentRequest(A), { to: A }, "bare address");
assert.deepEqual(parsePaymentRequest(`  ${A.toLowerCase()}  `), { to: A }, "lowercase, padded address");
assert.deepEqual(parsePaymentRequest(`https://qrypt.money/pay?to=${A}&amount=5`), { to: A, amount: "5", asset: undefined, link: true, chain: undefined }, "an old pay link names no network");
assert.deepEqual(parsePaymentRequest(`http://localhost:5180/pay?to=${A}&amount=0.25&asset=tEUR`), { to: A, amount: "0.25", asset: "tEUR", link: true, chain: undefined }, "any host, asset");
assert.equal(parsePaymentRequest(`https://qrypt.money/pay?to=${A}&amount=1e3`), null, "rejects odd amounts in pay links");
assert.equal(parsePaymentRequest(`https://qrypt.money/app?to=${A}`), null, "only /pay links");
assert.deepEqual(parsePaymentRequest(`ethereum:${A}@${C}?value=2.5e16`), { to: A, asset: "ETH", amount: "0.025" }, "EIP-681 ETH value");
assert.deepEqual(
  parsePaymentRequest(`ethereum:${T}@${C}/transfer?address=${A}&uint256=5000000`),
  { to: A, asset: getAddress(T), amount: "5" },
  "EIP-681 ERC-20 transfer, 6 decimals",
);
assert.equal(parsePaymentRequest(`ethereum:${A}@1?value=1`, undefined, C), null, "rejects another chain when scanning");
assert.equal(parsePaymentRequest(`ethereum:${A}@${C}?value=1`, undefined, C)?.to, A);
assert.equal(parsePaymentRequest(`ethereum:${A}?value=1e999999999`)?.amount, undefined);
assert.equal(parsePaymentRequest("hello"), null, "junk");
assert.equal(payLink("https://qrypt.money", { to: A, amount: "5" }, C), `https://qrypt.money/pay?to=${A}&amount=5&chain=${C}`);
assert.equal(parsePaymentRequest(`https://qrypt.money/pay?to=${A}&chain=705632405`)?.chain, 705632405n, "a link names its network");
assert.equal(parsePaymentRequest(`https://qrypt.money/pay?to=${A}&chain=x`), null, "or is refused");
assert.equal(payLink("https://qrypt.money", { to: A, asset: "tEUR" }, C), `https://qrypt.money/pay?to=${A}&asset=tEUR&chain=${C}`);
const roundTrip = parsePaymentRequest(payLink("https://qrypt.money", { to: A, amount: "12.5", asset: "tEUR" }, C));
assert.deepEqual(roundTrip, { to: A, amount: "12.5", asset: "tEUR", link: true, chain: C }, "pay link round trip");
console.log("PASS payment requests");
