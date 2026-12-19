// The built wallet against an in-memory Hegotá chain: no network, no keys, no dev server. Every /api/* request is
// answered here, the JSON-RPC relay by a small chain model that decodes each submitted transaction with the devnet-1
// codec and checks its leanSPHINCS proofs. It runs the paths a live network cannot force on demand:
//   create from a 24-word phrase (a wrong word refused first) -> onboarding refused by its daily limit, the service's
//   sentence shown -> retry deploys -> a sponsored payment refused by the sponsor's daily cap, its sentence shown ->
//   the gas-station flag -> top-up, then a self-paid v3 transaction that repays the sponsor in test USDC, settled from
//   its frame receipts by the hash the RPC returned.
// Needs `pnpm --filter app build` first.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, type Page, type Route } from "playwright";
import {
  decodeFunctionData,
  encodeAbiParameters,
  erc20Abi,
  getAddress,
  keccak256,
  pad,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { deployment } from "../packages/protocol/src/deployment.ts";
import { CREATE2_DEPLOYER_ADDRESS, CREATE2_DEPLOYER_CODE_HASH, chainIdHex, network } from "../packages/protocol/src/networks.ts";
import { decodeClaim, decodeHegota, fullHash, type HegotaTx } from "../packages/protocol/src/hegota.ts";
import { verifyHegota } from "../packages/protocol/src/hegota-sign.ts";
import {
  CREATE2_DEPLOYER_RUNTIME,
  ERC1271_FAIL,
  LEANSPHINCS_VERIFIER,
  RUNTIME_V3,
  SIGNER_CALLDATA,
  identityV3,
} from "../packages/protocol/src/hegota-account/index.ts";
import { profile } from "../app/src/lib/hegota/profile.ts";
import { confirmPhrase, readPhrase } from "./lib/hegota-wallet-e2e.ts";
import { phraseDeriver, phraseToEntropy } from "../app/src/lib/hegota/phrase.ts";
import { LeanSphincs } from "../packages/lean/hegota/protocol.ts";

const DIST = "app/dist";
assert(existsSync(DIST + "/app.html"), "build the app first: pnpm --filter app build");
assert.equal(keccak256(CREATE2_DEPLOYER_RUNTIME), CREATE2_DEPLOYER_CODE_HASH);

const origin = "https://localhost";
const USDC = deployment.usdc.toLowerCase() as Address;
const SPONSOR = deployment.sponsor.toLowerCase() as Address;
const RECIPIENT = "0x1111111111111111111111111111111111111111";
const TOP_UP = 10n ** 15n;
const lower = (a: string) => a.toLowerCase() as Address;
const quantity = (n: bigint | number) => toHex(n);

/** The chain as the wallet sees it: one account, a few tokens, blocks that advance as transactions land. */
const chain = {
  head: 100,
  code: new Map<Address, Hex>(),
  keys: new Map<Address, Hex>(),
  nonce: new Map<Address, bigint>(),
  eth: new Map<Address, bigint>(),
  tokens: new Map<string, bigint>(),
  mined: new Map<Hex, { tx: HegotaTx; block: number; payer: Address }>(),
};
const hashOf = (n: number) => keccak256(toHex("block " + n));
const blockAt = (n: number) => ({
  number: quantity(n),
  hash: n === 0 ? network.genesisHash : hashOf(n),
  timestamp: quantity(Math.floor(Date.now() / 1000)),
  baseFeePerGas: "0x7",
});
const held = (token: Address, who: Address) => chain.tokens.get(lower(token) + lower(who)) ?? 0n;
const move = (token: Address, from: Address, to: Address, amount: bigint) => {
  assert(held(token, from) >= amount, "token balance");
  chain.tokens.set(lower(token) + lower(from), held(token, from) - amount);
  chain.tokens.set(lower(token) + lower(to), held(token, to) + amount);
};

const submitted: { raw: Hex; layout: string }[] = [];
/** What a frame transaction looks like, frame by frame, for the assertions below. */
function layout(tx: HegotaTx) {
  return tx.frames
    .map((f) => {
      if (f.mode === 3) return lower(f.target ?? "0x") === LEANSPHINCS_VERIFIER ? "lean" : "secp";
      if (f.mode === 1) return "verify" + f.flags;
      return lower(f.target ?? tx.sender) === USDC ? "usdc" : "call";
    })
    .join(",");
}

function mine(raw: Hex): Hex {
  const tx = decodeHegota(raw);
  const sender = lower(tx.sender);
  assert.equal(chain.code.get(sender), RUNTIME_V3, "the sender runs account v3");
  assert.equal(tx.nonce, chain.nonce.get(sender) ?? 0n, "the nonce is current");
  assert.equal(tx.chainId, network.chainId);
  const lean = tx.frames.filter((f) => f.mode === 3 && lower(f.target ?? "0x") === LEANSPHINCS_VERIFIER);
  assert.equal(decodeClaim(lean[0].data).key.toLowerCase(), chain.keys.get(sender), "the first proof is the account's key");
  assert(verifyHegota(tx).slice(0, lean.length).every(Boolean), "every leanSPHINCS proof verifies");
  const sponsored = tx.frames.some((f) => f.mode === 1 && f.flags === 1);
  assert(!sponsored, "this chain admits no pay frame");
  assert((chain.eth.get(sender) ?? 0n) >= tx.maxFee, "the account can escrow its fee");
  chain.eth.set(sender, (chain.eth.get(sender) ?? 0n) - tx.maxFee);
  for (const f of tx.frames.filter((f) => f.mode === 2)) {
    const to = lower(f.target ?? sender);
    if (f.value) {
      chain.eth.set(sender, (chain.eth.get(sender) ?? 0n) - f.value);
      chain.eth.set(to, (chain.eth.get(to) ?? 0n) + f.value);
    }
    if (to === USDC) {
      const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: f.data });
      if (functionName === "transfer") move(to, sender, args[0] as Address, args[1] as bigint);
    }
  }
  chain.nonce.set(sender, tx.nonce + 1n);
  // Like reth's devnet-1 build: the node names a transaction by keccak256 of its bytes, not EIPs #12974's signing hash.
  const hash = fullHash(tx);
  chain.mined.set(hash, { tx, block: ++chain.head, payer: sender });
  submitted.push({ raw, layout: layout(tx) });
  return hash;
}

function rpc(method: string, params: unknown[]): unknown {
  const [a, b] = params as [unknown, unknown];
  switch (method) {
    case "eth_chainId":
      return chainIdHex;
    case "eth_getBlockByNumber":
      return blockAt(a === "latest" ? chain.head : Number(a));
    case "eth_getCode":
      return lower(a as string) === lower(CREATE2_DEPLOYER_ADDRESS) ? CREATE2_DEPLOYER_RUNTIME : (chain.code.get(lower(a as string)) ?? "0x");
    case "eth_getBalance":
      return quantity(chain.eth.get(lower(a as string)) ?? 0n);
    case "eth_getTransactionCount":
      return quantity(chain.nonce.get(lower(a as string)) ?? 0n);
    case "eth_getLogs":
      return [];
    case "eth_call": {
      const { to, data } = a as { to: Address; data: Hex };
      if (data === SIGNER_CALLDATA) {
        const key = chain.keys.get(lower(to));
        return key ? encodeAbiParameters([{ type: "address" }, { type: "bytes" }], [LEANSPHINCS_VERIFIER, key]) : "0x";
      }
      if (data.startsWith("0x70a08231")) return pad(quantity(held(to, ("0x" + data.slice(34)) as Address)), { size: 32 });
      if (data.startsWith("0x1626ba7e")) return pad(ERC1271_FAIL, { size: 32, dir: "right" });
      return "0x";
    }
    case "eth_sendRawTransaction":
      return mine(a as Hex);
    case "eth_getTransactionReceipt": {
      const m = chain.mined.get(lower(a as string) as Hex);
      if (!m) return null;
      return {
        transactionHash: a,
        blockNumber: quantity(m.block),
        blockHash: hashOf(m.block),
        status: "0x1",
        payer: m.payer,
        gasUsed: quantity(450_000),
        effectiveGasPrice: quantity(50_000_007),
        frameReceipts: m.tx.frames.map(() => ({ status: "0x1", outcome: "succeeded", gasUsed: "0x0", logs: [] })),
        logs: [],
      };
    }
  }
  throw Error("unexpected RPC " + method + " " + JSON.stringify(b ?? null));
}

let onboardRefuses = true;
const asked: string[] = [];
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
async function api(route: Route, path: string) {
  const request = route.request();
  asked.push(request.method() + " " + path);
  const body = request.method() === "POST" ? request.postDataJSON() : null;
  if (path === "/api/hegota") {
    try {
      return json(route, { jsonrpc: "2.0", id: body.id, result: rpc(body.method, body.params ?? []) });
    } catch (e) {
      return json(route, { jsonrpc: "2.0", id: body.id, error: { code: -32000, message: (e as Error).message } });
    }
  }
  if (path === "/api/onboard") {
    if (onboardRefuses) return json(route, { error: "Too many new wallets from this network today.", code: "onboard-limit" }, 429);
    const pk = (body.pk as Hex).toLowerCase() as Hex;
    const account = identityV3(pk).address;
    chain.code.set(account, RUNTIME_V3);
    chain.keys.set(account, pk);
    chain.nonce.set(account, 1n);
    chain.tokens.set(USDC + account, 100_000_000n);
    chain.head++;
    return json(route, { account, created: true });
  }
  if (path === "/api/sponsor" && request.method() === "GET")
    return json(route, { sponsor: SPONSOR, usdc: USDC, usdcPerEth: deployment.usdcPerEth, maxFeeWei: String(2n * 10n ** 14n), station: { enabled: true, topUpWei: String(TOP_UP), belowWei: String(2n * 10n ** 14n) } });
  if (path === "/api/sponsor") {
    const tx = decodeHegota(body.tx);
    assert.equal(layout(tx), "lean,secp,verify2,verify1,usdc,usdc", "the sponsored payment's frames");
    assert(verifyHegota(tx)[0], "the account's proof verifies before the sponsor is asked");
    return json(route, { error: "The sponsor is out for today. Try again tomorrow.", code: "sponsor-cap" }, 503);
  }
  if (path === "/api/station") {
    const account = lower(body.account);
    chain.eth.set(account, (chain.eth.get(account) ?? 0n) + TOP_UP);
    chain.head++;
    return json(route, { account, sent: true, hash: keccak256(toHex("top-up")), amount: String(TOP_UP) });
  }
  return json(route, { error: "not served offline" }, 404);
}

const click = (p: Page, name: string) => p.getByRole("button", { name, exact: true }).first().click();
async function pay(p: Page, amount: string) {
  await p.goto(origin + "/app#send");
  await p.reload();
  await p.locator("#asset").getByRole("button", { name: "USDC", exact: true }).click();
  await p.locator("#send-to").fill(RECIPIENT);
  await p.locator("#send-amount").fill(amount);
  await click(p, "Review payment");
  await p.getByText(/Network fee [0-9.]+ test USDC, repaid to Qrypt's gas sponsor/).waitFor();
  await click(p, "Sign and send");
}

const browser = await chromium.launch({ channel: "chromium", headless: true });
const errors: string[] = [];
let page: Page | undefined;
try {
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      errors.push("Unexpected request " + url.href);
      return route.abort();
    }
    if (url.pathname.startsWith("/api/")) return api(route, url.pathname);
    const file = url.pathname === "/app" || url.pathname === "/" ? "/app.html" : url.pathname;
    return route.fulfill({ path: DIST + file });
  });
  const p = (page = await context.newPage());
  p.setDefaultTimeout(60_000);
  p.on("pageerror", (e) => errors.push(e.message));

  // 0. A devnet-0 vault left on this device: the wallet opens as new and leaves it where it was (ADR 0001).
  const OLD = "qrypt.wallet.qrypt-hegota-0-58942c65b3-5646-v1.1.vault";
  await p.goto(origin + "/app");
  await p.evaluate((key) => localStorage.setItem(key, JSON.stringify({ v: 1, dataKey: {} })), OLD);
  await p.reload();

  // 1. Create from a fresh phrase. A wrong word is refused, then the three asked-for words open it.
  await click(p, "Create a new wallet");
  const phrase = await readPhrase(p);
  assert.equal(phrase.split(" ").length, 24);
  await confirmPhrase(p, phrase, true);
  // Passkey detection settles first: without a platform authenticator the form switches to a password on its own.
  await p.locator("#vault-password").or(p.getByRole("button", { name: /with Face ID$/, disabled: false })).first().waitFor();
  if (!(await p.locator("#vault-password").isVisible())) await p.getByText("Use a password instead").click();
  await p.locator("#vault-password").fill("offline-device-password");
  await p.locator("#vault-confirm").fill("offline-device-password");
  await click(p, "Create with a password");
  console.log("ok   created from 24 words; a wrong word was refused first");

  // 2. Onboarding is refused by its daily limit: the wallet opens and shows the service's own sentence, then retries.
  await p.getByText("Too many new wallets from this network today.").waitFor();
  const address = lower((await p.getByRole("button", { name: "Copy wallet address" }).getAttribute("title"))!);
  assert.equal(chain.code.get(address), undefined);
  onboardRefuses = false;
  await click(p, "Try again");
  await p.getByText("100.00").first().waitFor();
  assert.equal(chain.code.get(address), RUNTIME_V3);
  console.log("ok   onboarding's limit shown as the service wrote it; the retry deployed", address);

  // 3. The sponsor's daily cap: its sentence reaches the user unwrapped.
  await pay(p, "1");
  await p.getByRole("alert").filter({ hasText: "The sponsor is out for today. Try again tomorrow." }).waitFor();
  assert.equal(submitted.length, 0, "nothing was sent");
  console.log("ok   the sponsor's cap shown as the service wrote it; the co-sign request was a v3 sponsored payment");

  // 4. The gas-station flag: top-up, then a self-paid transaction that repays the sponsor in test USDC.
  await p.evaluate(() => localStorage.setItem("qrypt.payment", "station"));
  await pay(p, "1");
  const journal = `${profile}.activity.${getAddress(address)}`;
  const entry = await p.waitForFunction(
    (key) => {
      const [latest] = JSON.parse(localStorage.getItem(key) ?? "[]")
      return latest && latest.status !== "pending" && latest
    },
    journal,
    { timeout: 90_000, polling: 1000 },
  ).then((h) => h.jsonValue() as Promise<{ hash: Hex; status: string; via: string; payer: string; fee: string }>);
  assert.equal(entry.status, "included", JSON.stringify(entry));
  assert.equal(entry.via, "station");
  assert.equal(lower(entry.payer), address);
  assert(asked.includes("POST /api/station"), "the wallet asked the gas station for test ETH");
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].layout, "lean,verify3,usdc,usdc", "proof, self VERIFY, repay, payment");
  assert(chain.mined.has(entry.hash), "settled by the hash the RPC returned (the full hash here), not the codec's");
  assert.equal(held(USDC, RECIPIENT), 1_000_000n);
  assert(held(USDC, SPONSOR) > 0n, "the sponsor was repaid in test USDC");
  console.log("ok   gas station: top-up, then", submitted[0].layout, "repaying", entry.fee, "settled as", entry.hash);

  // 5. Another device rotates the account to this phrase's next key. This device does not adopt a key it did not move
  // to: it asks for a restore, which moves past that key (lean-sphincs #117).
  const d = await phraseDeriver(phraseToEntropy(phrase));
  const nextKey = toHex(new LeanSphincs(Uint8Array.from(Buffer.from(d.at(0, 1).slice(2), "hex"))).publicKey);
  d.wipe();
  chain.keys.set(address, nextKey);
  await p.reload();
  await p.getByText("Another device moved this account to a new key").first().waitFor();
  console.log("ok   a rotation made elsewhere is not adopted; the wallet asks for a restore");

  assert(await p.evaluate((key) => localStorage.getItem(key) !== null, OLD), "the devnet-0 vault is still there");
  console.log("ok   the devnet-0 vault was left in place and never opened");
  assert.deepEqual(errors, []);
  console.log("PASS offline wallet on account v3");
} catch (e) {
  console.error("requests:", asked.slice(-12).join(" | "), "submitted:", submitted.length, "errors:", errors);
  if (page) console.error((await page.getByRole("alert").allInnerTexts().catch(() => [])).join(" / "));
  throw e;
} finally {
  await browser.close();
}
