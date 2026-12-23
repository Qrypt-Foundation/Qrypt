// The built wallet against an in-memory Hegotá chain and Qrypt's own APIs, for scripts/e2e-wallet-offline.ts. Every
// request is answered here: the JSON-RPC relay by a chain that decodes each transaction with the codec, checks its
// leanSPHINCS proofs and applies its calls, and /api/* the way the services answer.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type Page, type Route } from "playwright";
import { decodeFunctionData, encodeAbiParameters, erc20Abi, getAddress, keccak256, pad, toHex, type Address, type Hex } from "viem";
import { deployment } from "../../packages/protocol/src/deployment.ts";
import { CREATE2_DEPLOYER_ADDRESS, CREATE2_DEPLOYER_CODE_HASH, chainIdHex, network } from "../../packages/protocol/src/networks.ts";
import { decodeClaim, decodeHegota, sigHash, type HegotaTx } from "../../packages/protocol/src/hegota.ts";
import { verifyHegota } from "../../packages/protocol/src/hegota-sign.ts";
import {
  ACCOUNT_V3_ABI,
  CREATE2_DEPLOYER_RUNTIME,
  ERC1271_FAIL,
  LEANSPHINCS_VERIFIER,
  RUNTIME_V3,
  SIGNER_CALLDATA,
  identityV3,
  repayUsdc,
} from "../../packages/protocol/src/hegota-account/index.ts";
import { profile } from "../../app/src/lib/hegota/profile.ts";
import { phraseDeriver, phraseToEntropy } from "../../app/src/lib/hegota/phrase.ts";
import { LeanSphincs } from "../../packages/lean/hegota/protocol.ts";
import { confirmPhrase, readPhrase } from "./hegota-wallet-e2e.ts";

const DIST = process.env.QRYPT_DIST ?? "app/dist";
export const origin = "https://localhost";
export const lower = (a: string) => a.toLowerCase() as Address;
export const USDC = lower(deployment.usdc);
export const TEUR = lower(deployment.tokens[0].address);
export const SPONSOR = lower(deployment.sponsor);
export const RECIPIENT = "0x1111111111111111111111111111111111111111" as Address;
const QUOTER = lower(deployment.uniswap.quoter);
const STATE_VIEW = lower(deployment.uniswap.stateView);
export const PASSWORD = "offline-device-password";
const quantity = (n: bigint | number) => toHex(n);
const TRANSFER = keccak256(toHex("Transfer(address,address,uint256)"));

type Refusal = { error: string; code?: string; status: number };

export class Chain {
  head = 100;
  code = new Map<Address, Hex>();
  keys = new Map<Address, Hex>();
  nonce = new Map<Address, bigint>();
  eth = new Map<Address, bigint>();
  private tokens = new Map<string, bigint>();
  mined: { hash: Hex; tx: HegotaTx; block: number; calls: string[] }[] = [];
  /** Accepted and waiting for a block, while `holding`. */
  pool: Hex[] = [];
  holding = false;
  /** Every eth_sendRawTransaction, and the refusals the next ones get from nodes that know less, or are slower. */
  offered: Hex[] = [];
  refusals: string[] = [];
  /** Tokens whose balance reads fail, as when an upstream times out. */
  unreadable = new Set<Address>();
  /** Tokens Qrypt does not list that sent a Transfer to anyone who asks. */
  strangers: Address[] = [];

  held = (token: Address, who: Address) => this.tokens.get(lower(token) + lower(who)) ?? 0n;
  give = (token: Address, who: Address, amount: bigint) => void this.tokens.set(lower(token) + lower(who), amount);
  ethOf = (who: Address) => this.eth.get(lower(who)) ?? 0n;
  fund = (who: Address, amount: bigint) => {
    this.eth.set(lower(who), this.ethOf(who) + amount);
    this.head++;
  };
  deploy(pk: Hex, usdc = 100_000_000n) {
    const account = lower(identityV3(pk).address);
    this.code.set(account, RUNTIME_V3);
    this.keys.set(account, pk);
    this.nonce.set(account, 1n);
    this.give(USDC, account, this.held(USDC, account) + usdc);
    this.head++;
    return account;
  }

  /** What any node checks before it takes a transaction into its public pool. */
  private admit(raw: Hex) {
    const tx = decodeHegota(raw);
    const sender = lower(tx.sender);
    assert.equal(this.code.get(sender), RUNTIME_V3, "the sender runs account v3");
    assert.equal(tx.nonce, this.nonce.get(sender) ?? 0n, "the nonce is not current");
    assert.equal(tx.chainId, network.chainId);
    const lean = tx.frames.filter((f) => f.mode === 3);
    assert(!tx.frames.some((f) => f.mode === 1 && f.flags !== 3), "unrecognized validation prefix");
    assert.equal(decodeClaim(lean[0].data).key.toLowerCase(), this.keys.get(sender), "the first proof is the account's key");
    assert(verifyHegota(tx).slice(0, lean.length).every(Boolean), "proof frame claim does not hold");
    assert(this.ethOf(sender) >= tx.maxFee + valueOf(tx), "insufficient funds for the maximum fee and the values");
    return { tx, sender };
  }
  submit(raw: Hex): Hex {
    this.offered.push(raw);
    const refusal = this.refusals.shift();
    if (refusal) throw Error(refusal);
    const { tx, sender } = this.admit(raw);
    const rival = this.pool.map(decodeHegota).find((t) => lower(t.sender) === sender && t.nonce === tx.nonce);
    if (rival && sigHash(rival) === sigHash(tx)) throw Error("already known");
    if (rival && (tx.maxFee * 10n < rival.maxFee * 11n || tx.priorityFee * 10n < rival.priorityFee * 11n))
      throw Error("replacement transaction underpriced");
    if (this.holding) {
      if (rival) this.pool = this.pool.filter((r) => sigHash(decodeHegota(r)) !== sigHash(rival));
      this.pool.push(raw);
      return sigHash(tx);
    }
    return this.mine(raw);
  }
  /** Includes a waiting transaction, whatever else the pool holds at its nonce. */
  include(raw: Hex) {
    this.pool = this.pool.filter((r) => r !== raw);
    return this.mine(raw);
  }
  private mine(raw: Hex): Hex {
    const { tx, sender } = this.admit(raw);
    const calls: string[] = [];
    const pays = (from: Address, to: Address, v: bigint) => {
      this.eth.set(from, this.ethOf(from) - v);
      this.eth.set(to, this.ethOf(to) + v);
    };
    this.eth.set(sender, this.ethOf(sender) - (tx.maxFee * 6n) / 10n);
    for (const f of tx.frames.filter((f) => f.mode === 2)) {
      const to = lower(f.target ?? sender);
      if (f.value) {
        pays(sender, to, f.value);
        calls.push("eth");
      }
      if (f.data === "0x") continue;
      if (to === sender) {
        const { functionName, args } = decodeFunctionData({ abi: ACCOUNT_V3_ABI, data: f.data });
        if (functionName === "rotate") this.keys.set(sender, (args![1] as Hex).toLowerCase() as Hex);
        calls.push(functionName);
        continue;
      }
      if (to !== USDC && to !== TEUR) {
        calls.push("contract");
        continue;
      }
      const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: f.data });
      if (functionName !== "transfer") {
        calls.push(functionName);
        continue;
      }
      const [dest, amount] = args as [Address, bigint];
      assert(this.held(to, sender) >= amount, "token balance");
      this.give(to, sender, this.held(to, sender) - amount);
      this.give(to, dest, this.held(to, dest) + amount);
      calls.push(lower(dest) === SPONSOR ? "repay" : to === USDC ? "usdc" : to === TEUR ? "teur" : to);
    }
    this.nonce.set(sender, tx.nonce + 1n);
    // Like today's devnet-1 nodes: a transaction is named by its signing hash, and by nothing else.
    const hash = sigHash(tx);
    this.mined.push({ hash, tx, block: ++this.head, calls });
    return hash;
  }

  rpc(method: string, params: unknown[]): unknown {
    const [a] = params;
    const hashOf = (n: number) => keccak256(toHex("block " + n));
    switch (method) {
      case "eth_chainId":
        return chainIdHex;
      case "eth_getBlockByNumber": {
        const n = a === "latest" ? this.head : Number(a);
        return { number: quantity(n), hash: n === 0 ? network.genesisHash : hashOf(n), timestamp: quantity(Math.floor(Date.now() / 1000)), baseFeePerGas: "0x7" };
      }
      case "eth_getCode":
        return lower(a as string) === lower(CREATE2_DEPLOYER_ADDRESS) ? CREATE2_DEPLOYER_RUNTIME : (this.code.get(lower(a as string)) ?? "0x");
      case "eth_getBalance":
        return quantity(this.ethOf(a as Address));
      case "eth_getTransactionCount":
        return quantity(this.nonce.get(lower(a as string)) ?? 0n);
      case "eth_getLogs": {
        const { topics } = a as { topics: (Hex | null)[] };
        if (!topics[2] || (a as { address?: unknown }).address) return [];
        return this.strangers.map((address, i) => ({ address, topics: [TRANSFER, pad(RECIPIENT), topics[2]], data: "0x01", blockNumber: "0x1", logIndex: quantity(i), transactionHash: hashOf(1) }));
      }
      case "eth_call": {
        const { to, data } = a as { to: Address; data: Hex };
        // Pools at a price of one, and a quote of 4.98 for whatever is asked.
        const word = [{ type: "uint256" }] as const;
        if (lower(to) === STATE_VIEW) return encodeAbiParameters([...word, ...word, ...word, ...word], [2n ** 96n, 0n, 0n, 500n]);
        if (lower(to) === QUOTER) return encodeAbiParameters([...word, ...word], [4_980_000n, 100_000n]);
        if (data === SIGNER_CALLDATA) {
          const key = this.keys.get(lower(to));
          return key ? encodeAbiParameters([{ type: "address" }, { type: "bytes" }], [LEANSPHINCS_VERIFIER, key]) : "0x";
        }
        if (data.startsWith("0x70a08231")) {
          if (this.unreadable.has(lower(to))) throw Object.assign(Error("upstream timed out"), { code: -32603 });
          return pad(quantity(this.held(to, ("0x" + data.slice(34)) as Address)), { size: 32 });
        }
        if (data.startsWith("0x1626ba7e")) return pad(ERC1271_FAIL, { size: 32, dir: "right" });
        return "0x";
      }
      case "eth_sendRawTransaction":
        return this.submit(a as Hex);
      case "eth_getTransactionReceipt": {
        const m = this.mined.find((x) => x.hash === lower(a as string));
        return m
          ? {
              transactionHash: m.hash,
              blockNumber: quantity(m.block),
              blockHash: hashOf(m.block),
              status: "0x1",
              payer: m.tx.sender,
              gasUsed: quantity(450_000),
              effectiveGasPrice: quantity(50_000_007),
              frameReceipts: m.tx.frames.map(() => ({ status: "0x1", gasUsed: "0x0", logs: [] })),
              logs: [],
            }
          : null;
      }
    }
    throw Error("unexpected RPC " + method);
  }
}
/** The ETH a transaction's calls send to other addresses. */
export const valueOf = (tx: HegotaTx) => tx.frames.reduce((s, f) => s + f.value, 0n);

/** Qrypt's services, answering as app/api does, with a refusal to give on demand. */
export class Services {
  chain: Chain;
  mode: "station" | "pay" | "off" = "station";
  topUpFeeWei = 3_000_000_000_000n;
  /** What POST /api/station (or /api/sponsor in `pay` mode) refuses with, `times` over (once). */
  refusal: (Refusal & { times?: number }) | null = null;
  /** Runs before a station request is judged: the moment something else moves the account. */
  before: (() => void) | null = null;
  /** The service also submits what it paid for, once the top-up lands. Best effort, so off by default. */
  submits = false;
  /** Top-ups wait here instead of landing, while `slow`. */
  slow = false;
  owed: { to: Address; amount: bigint; raw: Hex }[] = [];
  onboardRefuses: ((account: Address) => boolean) | null = null;
  asked: string[] = [];
  stationTxs: Hex[] = [];
  constructor(chain: Chain) {
    this.chain = chain;
  }
  land() {
    for (const { to, amount, raw } of this.owed.splice(0)) {
      this.chain.fund(to, amount);
      if (!this.submits) continue;
      try {
        this.chain.submit(raw);
      } catch {
        // Best effort: the wallet offers the same bytes itself.
      }
    }
  }
  answer(method: string, path: string, body: Record<string, unknown> | null): { status: number; body: unknown } {
    this.asked.push(method + " " + path);
    const refuse = (r: Refusal) => ({ status: r.status, body: { error: r.error, code: r.code } });
    if (path === "/api/onboard") {
      const pk = lower(body!.pk as string) as Hex;
      const account = lower(identityV3(pk).address);
      const deployed = this.chain.code.has(account);
      if (deployed && this.chain.held(USDC, account) >= 1_000_000n) return { status: 200, body: { account, created: false } };
      if (this.onboardRefuses?.(account)) return refuse({ error: "Too many new wallets from this network today.", code: "onboard-limit", status: 429 });
      if (deployed) this.chain.give(USDC, account, this.chain.held(USDC, account) + 100_000_000n);
      else this.chain.deploy(pk);
      this.chain.head++;
      return { status: 200, body: { account, created: !deployed } };
    }
    if (path === "/api/sponsor" && method === "GET")
      return {
        status: 200,
        body: { mode: this.mode, sponsor: SPONSOR, usdc: USDC, usdcPerEth: String(deployment.usdcPerEth), maxFeeWei: String(2n * 10n ** 14n), topUpFeeWei: String(this.topUpFeeWei) },
      };
    if (path === "/api/sponsor") {
      if (this.mode !== "pay") return refuse({ error: "The sponsor does not co-sign.", code: "sponsor-off", status: 503 });
      const tx = decodeHegota(body!.tx as Hex);
      assert.deepEqual(tx.frames.slice(2, 4).map((f) => [f.mode, f.flags]), [[1, 2], [1, 1]], "only_verify, then pay");
      assert(verifyHegota(tx)[0], "the account's proof verifies before the sponsor is asked");
      return refuse(this.refusal ?? { error: "no key offline", status: 500 });
    }
    if (path === "/api/station") return this.station(body!.tx as Hex, refuse);
    return { status: 404, body: { error: "not served offline" } };
  }
  private station(raw: Hex, refuse: (r: Refusal) => { status: number; body: unknown }) {
    if (typeof raw !== "string") return refuse({ error: "tx must be a hex-encoded frame transaction", status: 400 });
    this.stationTxs.push(raw);
    this.before?.();
    this.before = null;
    if (this.refusal && (this.refusal.times ?? 1) > 0) {
      this.refusal.times = (this.refusal.times ?? 1) - 1;
      return refuse(this.refusal);
    }
    if (this.mode !== "station") return refuse({ error: "The gas station is off.", code: "sponsor-off", status: 503 });
    const tx = decodeHegota(raw);
    const account = lower(tx.sender);
    assert(verifyHegota(tx).every(Boolean), "every proof verifies");
    if (tx.nonce !== this.chain.nonce.get(account)) return refuse({ error: "stale nonce", code: "stale", status: 409 });
    const short = tx.maxFee + valueOf(tx) - this.chain.ethOf(account);
    const topUp = short < 0n ? 0n : short;
    const repay = tx.frames.find((f) => f.mode === 2)!;
    const [to, amount] = decodeFunctionData({ abi: erc20Abi, data: repay.data }).args as [Address, bigint];
    assert.equal(lower(to), SPONSOR, "the first call repays the sponsor");
    const owed = repayUsdc(topUp + this.topUpFeeWei, BigInt(deployment.usdcPerEth));
    if (amount < owed || valueOf(tx) > this.chain.ethOf(account)) return refuse({ error: "the balance moved", code: "stale", status: 409 });
    if (this.chain.held(USDC, account) < amount) return refuse({ error: "the account cannot repay", status: 422 });
    // What is already on its way counts; what has landed is in the balance.
    const extra = topUp - this.owed.filter((o) => o.to === account).reduce((s, o) => s + o.amount, 0n);
    const hash = sigHash(tx);
    if (extra <= 0n) return { status: 200, body: { account, hash, topUp: { sent: false } } };
    this.owed.push({ to: account, amount: extra, raw });
    if (!this.slow) this.land();
    return { status: 200, body: { account, hash, topUp: { sent: true, hash: keccak256(hash), amount: String(extra) } } };
  }
}

export type Entry = { hash: Hex; raw?: Hex; kind: string; status: string; via?: string; fee?: string; label: string; nonce: string };
const journalKey = (account: Address) => `${profile}.activity.${getAddress(account)}`;

/** One browser profile: its own storage, the shared chain and services behind it. */
export class Device {
  context: BrowserContext;
  page: Page;
  errors: string[] = [];
  private constructor(context: BrowserContext, page: Page) {
    this.context = context;
    this.page = page;
  }
  static async open(browser: Browser, chain: Chain, services: Services) {
    assert(existsSync(DIST + "/app.html"), "build the app first: pnpm --filter app build");
    assert.equal(keccak256(CREATE2_DEPLOYER_RUNTIME), CREATE2_DEPLOYER_CODE_HASH);
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const device = new Device(context, page);
    page.setDefaultTimeout(60_000);
    page.on("pageerror", (e) => device.errors.push(e.message));
    const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }).catch(() => undefined);
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) {
        device.errors.push("Unexpected request " + url.href);
        return route.abort();
      }
      if (!url.pathname.startsWith("/api/")) return route.fulfill({ path: DIST + (["/app", "/", "/connect"].includes(url.pathname) ? "/app.html" : url.pathname) });
      const body = request.method() === "GET" ? null : request.postDataJSON();
      if (url.pathname === "/api/hegota") {
        try {
          return await json(route, { jsonrpc: "2.0", id: body.id, result: chain.rpc(body.method, body.params ?? []) });
        } catch (e) {
          return json(route, { jsonrpc: "2.0", id: body.id, error: { code: (e as { code?: number }).code ?? -32000, message: (e as Error).message } });
        }
      }
      const r = services.answer(request.method(), url.pathname, body);
      return json(route, r.body, r.status);
    });
    return device;
  }
  click = (name: string | RegExp) => this.page.getByRole("button", { name, exact: typeof name === "string" }).first().click();
  see = (text: string | RegExp, timeout?: number) => this.page.getByText(text).first().waitFor({ timeout });
  /** Opens a screen as a new visit does. */
  async visit(hash = "", account?: number) {
    await this.page.goto(origin + "/app" + (account ? "?account=" + account : "") + hash);
    await this.page.reload();
  }
  private async protect(action: string) {
    // Passkey detection settles first: without a platform authenticator the form switches to a password on its own.
    await this.page.locator("#vault-password").or(this.page.getByRole("button", { name: /with Face ID$/, disabled: false })).first().waitFor();
    if (!(await this.page.locator("#vault-password").isVisible())) await this.page.getByText("Use a password instead").click();
    await this.page.locator("#vault-password").fill(PASSWORD);
    await this.page.locator("#vault-confirm").fill(PASSWORD);
    await this.click(action + " with a password");
  }
  async create(wrongFirst = false) {
    await this.visit();
    await this.click("Create a new wallet");
    const phrase = await readPhrase(this.page);
    await confirmPhrase(this.page, phrase, wrongFirst);
    await this.protect("Create");
    return { phrase, address: await this.address() };
  }
  async restore(phrase: string) {
    await this.visit();
    await this.click("Restore with recovery phrase");
    await this.page.locator("#restore-phrase").fill(phrase);
    await this.click("Continue");
    await this.protect("Restore");
  }
  address = async () => lower((await this.page.getByRole("button", { name: "Copy wallet address" }).getAttribute("title", { timeout: 240_000 }))!);
  /** Fills in a payment and opens its review. */
  async review(amount: string, asset = "USDC") {
    await this.visit("#send");
    await this.page.locator("#asset").getByRole("button", { name: asset, exact: true }).click();
    await this.page.locator("#send-to").fill(RECIPIENT);
    await this.page.locator("#send-amount").fill(amount);
    await this.click("Review payment");
  }
  feeLine = () => this.page.getByText(/^(Maximum network|Network) fee /).innerText();
  sign = () => this.click("Sign and send");
  alert = (text: string | RegExp) => this.page.getByRole("alert").filter({ hasText: text }).first().waitFor();
  journal = (account: Address) => this.page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "[]") as Entry[], journalKey(account));
  /** Signatures this device has counted, for every key. */
  signatures = () =>
    this.page.evaluate(() => Object.keys(localStorage).reduce((n, k) => (k.includes(".usage.") ? n + Number(localStorage.getItem(k)) : n), 0));
  /** The newest entry once `done` holds for it. */
  async settled(account: Address, done: (e: Entry) => boolean = (e) => e.status !== "pending", timeout = 90_000) {
    const end = Date.now() + timeout;
    for (;;) {
      const [latest] = await this.journal(account);
      if (latest && done(latest)) return latest;
      if (Date.now() > end) assert.fail("the wallet did not settle: " + JSON.stringify({ ...latest, raw: undefined }));
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}
/** A public key of a phrase, derived here the way the wallet does. */
export async function pkOf(phrase: string, path: number, index: number) {
  const d = await phraseDeriver(phraseToEntropy(phrase));
  const pk = toHex(new LeanSphincs(Uint8Array.from(Buffer.from(d.at(path, index).slice(2), "hex"))).publicKey);
  d.wipe();
  return lower(pk) as Hex;
}
export const launch = () => chromium.launch({ channel: "chromium", headless: true });
