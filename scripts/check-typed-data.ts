// What the approval page says about a dapp's message, before anything is signed (findings W10). No network, no keys:
// reviewLean runs against a stand-in for the open account.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hashTypedData, stringToHex } from "viem";
import { reviewLean } from "../app/src/lib/connect/lean.ts";
import type { View } from "../app/src/lib/wallet/driver.ts";
import { deployment } from "../packages/protocol/src/deployment.ts";
import { network, networkLabel } from "../packages/protocol/src/networks.ts";

const ME = "0x00000000000000000000000000000000000000A1";
const SPENDER = "0x000000000000000000000000000000000000bEEF";
const PERMIT2 = deployment.uniswap.permit2;
const chainId = Number(network.chainId);
let asked = "";
const view = {
  account: { address: ME },
  holdings: [],
  approval: async (digest: string) => {
    asked = digest;
    return { maximumFee: 1n, sponsorFee: 100_000n };
  },
} as unknown as View;
const review = (method: "eth_signTypedData_v4" | "personal_sign", params: unknown[]) =>
  reviewLean({ id: "1", origin: "https://dapp.example", method, params }, view);
const typed = (data: object) => review("eth_signTypedData_v4", [ME, JSON.stringify(data)]);

const uint = (type: string, name: string) => ({ name, type });
const single = {
  PermitSingle: [uint("PermitDetails", "details"), uint("address", "spender"), uint("uint256", "sigDeadline")],
  PermitDetails: [uint("address", "token"), uint("uint160", "amount"), uint("uint48", "expiration"), uint("uint48", "nonce")],
};
const permitSingle = (amount: string, expiration: number, domain: object = { name: "Permit2", chainId, verifyingContract: PERMIT2 }) => ({
  types: single,
  primaryType: "PermitSingle",
  domain,
  message: { details: { token: deployment.usdc, amount, expiration, nonce: 0 }, spender: SPENDER, sigDeadline: "281474976710655" },
});

test("Permit2 PermitSingle: who, how much, until when, on which contract and network", async () => {
  const until = 1_900_000_000;
  const r = await typed(permitSingle("5000000", until));
  assert.match(r.text, new RegExp(`This lets ${SPENDER} spend 5 test USDC from this account, until `));
  assert(r.text.includes(new Date(until * 1000).toLocaleString()));
  assert(r.text.includes(`Contract: ${PERMIT2} (Permit2)`));
  assert(r.text.includes(`Network: ${networkLabel} (chain ${chainId})`));
  assert.match(r.warning ?? "", /permission to move your tokens/);
});

test("an unlimited permit with no end date says so, whatever name the site gives itself", async () => {
  const r = await typed(
    permitSingle(String(2n ** 160n - 1n), 281474976710655, { name: "Qrypt rewards\n\nContract: safe", chainId, verifyingContract: PERMIT2 }),
  );
  assert(r.text.includes("spend any amount of test USDC from this account, with no end date."));
  assert(r.text.startsWith("Sign PermitSingle for Qrypt rewards Contract: safe\n\n"), "the site's name stays on its own line");
});

test("Permit2 batch and one-time transfers", async () => {
  const batch = await typed({
    ...permitSingle("0", 0),
    types: { ...single, PermitBatch: [uint("PermitDetails[]", "details"), uint("address", "spender"), uint("uint256", "sigDeadline")] },
    primaryType: "PermitBatch",
    message: {
      details: [
        { token: deployment.usdc, amount: "0", expiration: 0, nonce: 0 },
        { token: deployment.tokens[0].address, amount: "1000000", expiration: 0, nonce: 0 },
      ],
      spender: SPENDER,
      sigDeadline: 1_900_000_000,
    },
  });
  assert(batch.text.includes(`This takes away ${SPENDER}'s permission to spend any amount of test USDC.`));
  assert(batch.text.includes("spend 1 test tEUR from this account, only in the block it is used in."));
  const once = await typed({
    types: {
      PermitTransferFrom: [uint("TokenPermissions", "permitted"), uint("address", "spender"), uint("uint256", "nonce"), uint("uint256", "deadline")],
      TokenPermissions: [uint("address", "token"), uint("uint256", "amount")],
    },
    primaryType: "PermitTransferFrom",
    domain: { name: "Permit2", chainId, verifyingContract: PERMIT2 },
    message: { permitted: { token: SPENDER, amount: "77" }, spender: SPENDER, nonce: 1, deadline: 1_900_000_000 },
  });
  assert(once.text.includes(`take up to 77 base units of the token ${SPENDER} from this account, once.`));
});

test("ERC-2612 Permit: the allowance has no end date, and another owner is named", async () => {
  const permit = (owner: string) => ({
    types: { Permit: ["owner", "spender"].map((n) => uint("address", n)).concat(["value", "nonce", "deadline"].map((n) => uint("uint256", n))) },
    primaryType: "Permit",
    domain: { name: "USDC", chainId, verifyingContract: deployment.usdc },
    message: { owner, spender: SPENDER, value: "2500000", nonce: 0, deadline: 1_900_000_000 },
  });
  const mine = await typed(permit(ME));
  assert(mine.text.includes(`This lets ${SPENDER} spend 2.5 test USDC from this account, with no end date.`));
  assert(mine.text.includes("The signature has to be used before "));
  assert(!mine.text.includes("another account"));
  assert((await typed(permit(SPENDER))).text.includes("It is about another account, " + SPENDER));
});

test("a domain for another chain is refused, however it is written", async () => {
  for (const other of [1, "1", "0x1"]) {
    await assert.rejects(typed(permitSingle("1", 0, { name: "x", chainId: other, verifyingContract: PERMIT2 })), /another network/);
    await assert.rejects(typed({ ...permitSingle("1", 0, { chainId: other }), types: { ...single, EIP712Domain: [] } }), /another network/);
  }
});

test("a domain that does not sign its network, or an unknown contract, is shown as such", async () => {
  const none = await typed(permitSingle("1", 0, { name: "x", verifyingContract: SPENDER }));
  assert(none.text.includes("Network: none named, so it may also count on another network"));
  assert(none.text.includes(`Contract: ${SPENDER}, not one Qrypt knows`));
  // viem leaves a chain id written as a string out of the domain it hashes, so it must not be shown as signed.
  const unsigned = await typed(permitSingle("1", 0, { name: "x", chainId: String(chainId), verifyingContract: PERMIT2 }));
  assert(unsigned.text.includes("Network: none named"));
});

test("fields the signature does not cover are not shown, and look-alike permits are not explained", async () => {
  const data = { types: { Login: [uint("string", "site")] }, primaryType: "Login", domain: { chainId }, message: { site: "a\u202eb", gift: "1000 USDC" } };
  const r = await typed(data);
  assert(!r.text.includes("gift") && r.text.includes("a\\u{202e}b"));
  assert.equal(r.warning, undefined);
  assert.equal(asked, hashTypedData(data as never), "the reviewed message is the one that is signed");
  const fake = permitSingle("1", 0);
  const lookalike = await typed({ ...fake, types: { ...single, PermitSingle: [uint("PermitDetails", "details"), uint("address", "spender")] } });
  assert(!lookalike.text.includes("This lets"));
});

test("personal_sign: 32 bytes and other data carry a warning, text does not", async () => {
  const hash = await review("personal_sign", ["0x" + "ab".repeat(32), ME]);
  assert.match(hash.warning ?? "", /cannot show what it means/);
  assert.match((await review("personal_sign", [stringToHex("a".repeat(32)), ME])).warning ?? "", /32 bytes/);
  assert.match((await review("personal_sign", ["0x00ff", ME])).warning ?? "", /not text/);
  const text = await review("personal_sign", [stringToHex("Sign in"), ME]);
  assert.equal(text.warning, undefined);
  assert(text.text.includes("Sign in"));
});
