// The built wallet against an in-memory Hegotá chain, for suites that need several devices, tabs or accounts. No network,
// no keys, no dev server: every request of a page is answered here, and each submitted transaction is decoded with the
// devnet-1 codec and its leanSPHINCS proofs are checked, as scripts/e2e-wallet-offline.ts does for one device.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, type BrowserContext, type Page, type Route } from "playwright";
import { decodeFunctionData, encodeAbiParameters, erc20Abi, keccak256, pad, toHex, type Address, type Hex } from "viem";
import { LeanSphincs } from "../../packages/lean/hegota/protocol.ts";
import { deployment } from "../../packages/protocol/src/deployment.ts";
import {
  ACCOUNT_V3_ABI,
  CREATE2_DEPLOYER_RUNTIME,
  ERC1271_FAIL,
  LEANSPHINCS_VERIFIER,
  RUNTIME_V3,
  SIGNER_CALLDATA,
  identityV3,
} from "../../packages/protocol/src/hegota-account/index.ts";
import { verifyHegota } from "../../packages/protocol/src/hegota-sign.ts";
import { decodeClaim, decodeHegota, fullHash, type HegotaTx } from "../../packages/protocol/src/hegota.ts";
import { CREATE2_DEPLOYER_ADDRESS, chainIdHex, network } from "../../packages/protocol/src/networks.ts";
import { phraseDeriver, phraseToEntropy } from "../../app/src/lib/hegota/phrase.ts";
import { confirmPhrase, readPhrase } from "./hegota-wallet-e2e.ts";

/** The build under test. Another one can be named to show that a check fails on it. */
export const DIST = process.env.QRYPT_DIST ?? "app/dist";
export const origin = "https://localhost";
export const PASSWORD = "offline-device-password";
export const USDC = deployment.usdc.toLowerCase() as Address;
const SPONSOR = deployment.sponsor.toLowerCase() as Address;
const TOP_UP = 10n ** 15n;
export const lower = (a: string) => a.toLowerCase() as Address;
const quantity = (n: bigint | number) => toHex(n);

export const chain = {
  head: 100,
  genesis: network.genesisHash as Hex,
  code: new Map<Address, Hex>(),
  keys: new Map<Address, Hex>(),
  nonce: new Map<Address, bigint>(),
  eth: new Map<Address, bigint>(),
  tokens: new Map<string, bigint>(),
  mined: new Map<Hex, { tx: HegotaTx; block: number }>(),
  /** While true the pool takes transactions without mining them. `held` keeps them in order. */
  stalled: false,
  held: [] as Hex[],
  /** What each mined transaction did, frame by frame. */
  done: [] as string[],
};
const hashOf = (n: number) => keccak256(toHex("block " + n));
const blockAt = (n: number) => ({
  number: quantity(n),
  hash: n === 0 ? chain.genesis : hashOf(n),
  timestamp: quantity(Math.floor(Date.now() / 1000)),
  baseFeePerGas: "0x7",
});
const tokenKey = (token: string, who: string) => lower(token) + lower(who);
export const balance = (token: Address, who: Address) => chain.tokens.get(tokenKey(token, who)) ?? 0n;
const add = <K>(map: Map<K, bigint>, key: K, by: bigint) => map.set(key, (map.get(key) ?? 0n) + by);

export function mine(raw: Hex): Hex {
  const tx = decodeHegota(raw);
  const sender = lower(tx.sender);
  assert.equal(chain.code.get(sender), RUNTIME_V3, "the sender runs account v3");
  if (tx.nonce !== chain.nonce.get(sender)) throw Error("nonce too low");
  const lean = tx.frames.filter((f) => f.mode === 3 && lower(f.target ?? "0x") === LEANSPHINCS_VERIFIER);
  assert.equal(decodeClaim(lean[0].data).key.toLowerCase(), chain.keys.get(sender), "the first proof is the account's key");
  assert(verifyHegota(tx).slice(0, lean.length).every(Boolean), "every leanSPHINCS proof verifies");
  assert(!tx.frames.some((f) => f.mode === 1 && f.flags === 1), "this chain admits no pay frame");
  assert((chain.eth.get(sender) ?? 0n) >= tx.maxFee, "the account can escrow its fee");
  add(chain.eth, sender, -tx.maxFee);
  const did: string[] = [];
  for (const f of tx.frames.filter((f) => f.mode === 2)) {
    const to = lower(f.target ?? sender);
    if (f.value) {
      add(chain.eth, sender, -f.value);
      add(chain.eth, to, f.value);
      did.push("eth");
    }
    if (f.data === "0x") continue;
    if (to === sender) {
      const { functionName, args } = decodeFunctionData({ abi: ACCOUNT_V3_ABI, data: f.data });
      if (functionName === "rotate") chain.keys.set(sender, (args![1] as Hex).toLowerCase() as Hex);
      did.push(functionName);
    } else {
      const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: f.data });
      assert.equal(functionName, "transfer");
      const [recipient, amount] = args as [Address, bigint];
      assert(balance(to, sender) >= amount, "token balance");
      add(chain.tokens, tokenKey(to, sender), -amount);
      add(chain.tokens, tokenKey(to, recipient), amount);
      did.push(lower(recipient) === SPONSOR ? "repay" : "transfer");
    }
  }
  chain.nonce.set(sender, tx.nonce + 1n);
  const hash = fullHash(tx);
  chain.mined.set(hash, { tx, block: ++chain.head });
  chain.done.push(did.join(","));
  return hash;
}

function rpc(method: string, params: unknown[]): unknown {
  const [a] = params;
  const who = typeof a === "string" ? lower(a) : ("0x" as Address);
  switch (method) {
    case "eth_chainId":
      return chainIdHex;
    case "eth_getBlockByNumber":
      return blockAt(a === "latest" ? chain.head : Number(a));
    case "eth_getCode":
      return who === lower(CREATE2_DEPLOYER_ADDRESS) ? CREATE2_DEPLOYER_RUNTIME : (chain.code.get(who) ?? "0x");
    case "eth_getBalance":
      return quantity(chain.eth.get(who) ?? 0n);
    case "eth_getTransactionCount":
      return quantity(chain.nonce.get(who) ?? 0n);
    case "eth_getLogs":
      return [];
    case "eth_call": {
      const { to, data } = a as { to: Address; data: Hex };
      if (data === SIGNER_CALLDATA) {
        const key = chain.keys.get(lower(to));
        return key ? encodeAbiParameters([{ type: "address" }, { type: "bytes" }], [LEANSPHINCS_VERIFIER, key]) : "0x";
      }
      if (data.startsWith("0x70a08231")) return pad(quantity(balance(to, ("0x" + data.slice(34)) as Address)), { size: 32 });
      if (data.startsWith("0x1626ba7e")) return pad(ERC1271_FAIL, { size: 32, dir: "right" });
      return "0x";
    }
    case "eth_sendRawTransaction":
      if (!chain.stalled) return mine(a as Hex);
      chain.held.push(a as Hex);
      return fullHash(decodeHegota(a as Hex));
    case "eth_getTransactionReceipt": {
      const m = chain.mined.get(who as Hex);
      if (!m) return null;
      return {
        transactionHash: a,
        blockNumber: quantity(m.block),
        blockHash: hashOf(m.block),
        status: "0x1",
        payer: m.tx.sender,
        gasUsed: quantity(450_000),
        effectiveGasPrice: quantity(50_000_007),
        frameReceipts: m.tx.frames.map(() => ({ status: "0x1", outcome: "succeeded" })),
      };
    }
  }
  throw Error("unexpected RPC " + method);
}

/** Onboarding as the service does it: the account at its first key's address, with 100 test USDC. */
export function deploy(pk: Hex) {
  const account = identityV3(pk).address;
  if (chain.code.has(account)) return account;
  chain.code.set(account, RUNTIME_V3);
  chain.keys.set(account, pk);
  chain.nonce.set(account, 1n);
  add(chain.tokens, tokenKey(USDC, account), 100_000_000n);
  chain.head++;
  return account;
}
/** The recovery store: records by passkey id, as app/api/recovery.ts keeps them, without its signature checks. */
const recovery = new Map<string, { account: Address }[]>();

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", headers: cors, body: JSON.stringify(body) });
/** Answers one request to the wallet's API or to the node. */
export async function answer(route: Route) {
  const request = route.request();
  const url = new URL(request.url());
  const path = url.origin === new URL(network.rpc).origin ? "/api/hegota" : url.pathname;
  if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  const body = request.method() === "GET" ? null : request.postDataJSON();
  if (path === "/api/hegota") {
    try {
      return json(route, { jsonrpc: "2.0", id: body.id, result: rpc(body.method, body.params ?? []) });
    } catch (e) {
      return json(route, { jsonrpc: "2.0", id: body.id, error: { code: -32000, message: (e as Error).message } });
    }
  }
  if (path === "/api/onboard") return json(route, { account: deploy(lower(body.pk)), created: true });
  if (path === "/api/sponsor" && !body)
    return json(route, {
      mode: "station",
      sponsor: SPONSOR,
      usdc: USDC,
      usdcPerEth: deployment.usdcPerEth,
      maxFeeWei: String(2n * 10n ** 14n),
      topUpFeeWei: String(2n * 10n ** 12n),
      station: { enabled: true, topUpWei: String(TOP_UP), belowWei: String(2n * 10n ** 14n) },
    });
  if (path === "/api/station") {
    // The signed transaction (FIX-BRIEF), or the account alone as PR #1 first sent it.
    const tx = body.tx ? decodeHegota(body.tx) : null;
    const account = lower(tx?.sender ?? body.account);
    const value = tx?.frames.reduce((sum, f) => sum + f.value, 0n) ?? 0n;
    const short = tx ? tx.maxFee + value - (chain.eth.get(account) ?? 0n) : TOP_UP;
    if (short > 0n) add(chain.eth, account, short);
    chain.head++;
    const hash = keccak256(toHex("top-up " + chain.head));
    return json(route, { account, sent: true, hash, amount: String(short), topUp: { sent: short > 0n, hash, amount: String(short) } });
  }
  if (path === "/api/recovery") {
    const id = body?.id ?? url.searchParams.get("id");
    const records = recovery.get(id) ?? [];
    if (!body) return records.length ? json(route, { records }) : json(route, { error: "no recovery record for this passkey" }, 404);
    recovery.set(id, [...records.filter((r) => r.account !== body.record.account), body.record]);
    return json(route, { ok: true });
  }
  return json(route, { error: "not served offline" }, 404);
}

/** One browser. Each `device` is a separate profile on the same chain. */
export async function launch() {
  assert(existsSync(DIST + "/app.html"), "build the app first: pnpm --filter app build");
  const browser = await chromium.launch({ channel: "chromium", headless: true });
  const errors: string[] = [];
  /** `rewrite` changes a script before it runs, for a site built for another network. */
  async function device(opts: { phone?: boolean; rewrite?: (js: string) => string } = {}) {
    const context = await browser.newContext({
      serviceWorkers: "block",
      viewport: opts.phone ? { width: 390, height: 844 } : { width: 1280, height: 860 },
    });
    await serve(context, errors, opts.rewrite);
    return context;
  }
  async function page(context: BrowserContext) {
    const p = await context.newPage();
    p.setDefaultTimeout(60_000);
    p.on("pageerror", (e) => errors.push(e.message));
    return p;
  }
  return { browser, device, page, errors };
}
export async function serve(context: BrowserContext, errors: string[], rewrite?: (js: string) => string) {
  const { readFile } = await import("node:fs/promises");
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      errors.push("Unexpected request " + url.href);
      return route.abort();
    }
    if (url.pathname.startsWith("/api/")) return answer(route);
    const file = DIST + (url.pathname === "/app" ? "/app.html" : url.pathname);
    if (rewrite && file.endsWith(".js"))
      return route.fulfill({ contentType: "text/javascript", body: rewrite(await readFile(file, "utf8")) });
    return route.fulfill({ path: file });
  });
}

export const button = (p: Page, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" }).first();
export async function choosePassword(p: Page, action: string, password = PASSWORD) {
  // Passkey detection settles first: without a platform authenticator the form switches to a password on its own.
  await p.locator("#vault-password").or(p.getByRole("button", { name: /with Face ID$/, disabled: false })).first().waitFor();
  if (!(await p.locator("#vault-password").isVisible())) await p.getByText("Use a password instead").click();
  await p.locator("#vault-password").fill(password);
  await p.locator("#vault-confirm").fill(password);
  await button(p, action + " with a password").click();
}
/** The open account's address, once nothing is loading or being secured. */
export const opened = async (p: Page, timeout = 240_000) =>
  lower((await button(p, "Copy wallet address").getAttribute("title", { timeout }))!);
export async function create(p: Page, url = origin + "/app") {
  await p.goto(url);
  await button(p, "Create a new wallet").click();
  const phrase = await readPhrase(p);
  await confirmPhrase(p, phrase);
  await choosePassword(p, "Create");
  const address = await opened(p);
  await p.getByText("100.00").first().waitFor();
  return { phrase, address };
}
/** Fills the restore dialog, however it was opened. */
export async function restoreIn(p: Page, phrase: string, password = PASSWORD) {
  await p.locator("#restore-phrase").fill(phrase);
  await p.getByRole("dialog").getByRole("button", { name: "Continue", exact: true }).click();
  await choosePassword(p, "Restore", password);
}
export async function unlock(p: Page, password = PASSWORD) {
  await p.locator("#unlock-password").fill(password);
  await button(p, "Unlock with password").click();
}
/** The public key at (account', index) of a phrase, derived here the way the wallet does. */
export async function keyAt(phrase: string, path: number, index: number) {
  const d = await phraseDeriver(phraseToEntropy(phrase));
  const seed = Uint8Array.from(Buffer.from(d.at(path, index).slice(2), "hex"));
  d.wipe();
  return toHex(new LeanSphincs(seed).publicKey).toLowerCase() as Hex;
}
export const storage = (p: Page) =>
  p.evaluate(() => ({ local: Object.keys(localStorage).sort(), session: Object.keys(sessionStorage).sort() }));
