// The built wallet against an in-memory Hegotá chain and Qrypt's own APIs, for every offline browser suite. Every request
// is answered here: the JSON-RPC relay by a chain that decodes each transaction with the codec, checks its
// leanSPHINCS proofs and applies its calls, and /api/* the way the services answer. The gas station judges a transaction with
// the service's own checks and prices (app/api/_sponsor.ts), so a rule that changes there changes here.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { chromium, type Browser, type BrowserContext, type Page, type Route } from "playwright";
import { decodeFunctionData, encodeAbiParameters, erc20Abi, getAddress, keccak256, pad, toHex, type Address, type Hex } from "viem";
import { deployment } from "../../packages/protocol/src/deployment.ts";
import { CREATE2_DEPLOYER_ADDRESS, CREATE2_DEPLOYER_CODE_HASH, NETWORK_HEADER, chainIdHex, network, networkId } from "../../packages/protocol/src/networks.ts";
import { MOVED_MESSAGE } from "../../app/api/_network.ts";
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
} from "../../packages/protocol/src/hegota-account/index.ts";
import { SPONSOR_MAX_TIP_WEI, checkStationV3 } from "../../packages/protocol/src/hegota-account/sponsor.ts";
import { Refusal as ServiceRefusal, checkPrice, checked, terms } from "../../app/api/_sponsor.ts";
import { profile } from "../../app/src/lib/hegota/profile.ts";
import { phraseDeriver, phraseToEntropy } from "../../app/src/lib/hegota/phrase.ts";
import { LeanSphincs } from "../../packages/lean/hegota/protocol.ts";
import { confirmPhrase, readPhrase } from "./hegota-wallet-e2e.ts";

/** The build under test. Another one can be named to show that a check fails on it. */
export const DIST = process.env.QRYPT_DIST ?? "app/dist";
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
/** What every block of the in-memory chain charges per gas. */
const BASE_FEE = 7n;
const TRANSFER = keccak256(toHex("Transfer(address,address,uint256)"));

type Refusal = { error: string; code?: string; status: number };

export class Chain {
  head = 100;
  /** A relaunched network has another one. */
  genesis: Hex = network.genesisHash;
  code = new Map<Address, Hex>();
  keys = new Map<Address, Hex>();
  nonce = new Map<Address, bigint>();
  eth = new Map<Address, bigint>();
  private tokens = new Map<string, bigint>();
  mined: { hash: Hex; tx: HegotaTx; block: number; calls: string[]; failed: boolean }[] = [];
  /** Accepted and waiting for a block, while `holding`. */
  pool: Hex[] = [];
  holding = false;
  baseFee = BASE_FEE;
  /** While holding, each transaction reaches a node that has not heard of the others, so rivals at one nonce all wait. */
  apart = false;
  /** Every eth_sendRawTransaction, and the refusals the next ones get from nodes that know less, or are slower. */
  offered: Hex[] = [];
  /** Top-ups of the gas station that have landed, by their hash. */
  transfers = new Set<string>();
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

  /** What `eth_call signer()` returns: nothing before the account exists. */
  signerOf(account: Address): Hex {
    const key = this.keys.get(lower(account));
    return key ? encodeAbiParameters([{ type: "address" }, { type: "bytes" }], [LEANSPHINCS_VERIFIER, key]) : "0x";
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
    const waiting = this.pool.map((raw) => decodeHegota(raw)).filter((t) => lower(t.sender) === sender && t.nonce === tx.nonce);
    if (waiting.some((t) => sigHash(t) === sigHash(tx))) throw Error("already known");
    const rival = this.apart ? undefined : waiting[0];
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
        if (functionName === "rotate" && !this.failing) this.keys.set(sender, (args![1] as Hex).toLowerCase() as Hex);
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
    this.mined.push({ hash, tx, block: ++this.head, calls, failed: this.failing });
    return hash;
  }

  /** Requests to the relay or the node, whatever number of calls each held. */
  requests = 0;
  /** Makes the last frame of what is mined from now on fail. */
  failing = false;

  rpc(method: string, params: unknown[]): unknown {
    const [a] = params;
    const hashOf = (n: number) => keccak256(toHex("block " + n));
    switch (method) {
      case "eth_chainId":
        return chainIdHex;
      case "eth_getBlockByNumber": {
        const n = a === "latest" ? this.head : Number(a);
        return { number: quantity(n), hash: n === 0 ? this.genesis : hashOf(n), timestamp: quantity(Math.floor(Date.now() / 1000)), baseFeePerGas: quantity(this.baseFee) };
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
        if (data === SIGNER_CALLDATA) return this.signerOf(to);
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
        if (this.transfers.has(lower(a as string))) return { transactionHash: lower(a as string), blockNumber: quantity(this.head), blockHash: hashOf(this.head), status: "0x1" };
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
              frameReceipts: m.tx.frames.map((_, i) => ({ status: m.failed && i === m.tx.frames.length - 1 ? "0x0" : "0x1", gasUsed: "0x0", logs: [] })),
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
  /** Accounts that had their test ETH today. */
  dripped = new Set<Address>();
  mode: "station" | "pay" | "off" = "station";
  /** What POST /api/station (or /api/sponsor in `pay` mode) refuses with, `times` over (once). */
  refusal: (Refusal & { times?: number }) | null = null;
  /** Runs before a station request is judged: the moment something else moves the account. */
  before: (() => void) | null = null;
  /** The network the service runs on. The real one refuses clients of any other (app/api/_network.ts). */
  network = networkId;
  /** The service also submits what it paid for, once the top-up lands. Best effort, so off by default. */
  submits = false;
  /** Top-ups wait here instead of landing, while `slow`. */
  slow = false;
  owed: { to: Address; amount: bigint; raw: Hex; hash: Hex }[] = [];
  onboardRefuses: ((account: Address) => boolean) | null = null;
  /** Recovery records by passkey id, as app/api/recovery.ts keeps them, without its signature checks. */
  private recovery = new Map<string, { account: Address }[]>();
  asked: string[] = [];
  stationTxs: Hex[] = [];
  constructor(chain: Chain) {
    this.chain = chain;
  }
  land() {
    for (const { to, amount, raw, hash } of this.owed.splice(0)) {
      this.chain.transfers.add(hash);
      this.chain.fund(to, amount);
      if (!this.submits) continue;
      try {
        this.chain.submit(raw);
      } catch {
        // Best effort: the wallet offers the same bytes itself.
      }
    }
  }
  answer(method: string, url: URL, body: Record<string, unknown> | null): { status: number; body: unknown } {
    const path = url.pathname;
    this.asked.push(method + " " + path);
    const refuse = (r: Refusal) => ({ status: r.status, body: { error: r.error, code: r.code } });
    if (path === "/api/faucet") {
      const account = lower(body!.account as string) as Address;
      if (this.dripped.has(account)) return refuse({ error: "This account already got its test ETH for today.", code: "faucet-limit", status: 429 });
      this.dripped.add(account);
      this.chain.fund(account, 10n ** 16n);
      return { status: 200, body: { sent: keccak256(account), wei: String(10n ** 16n) } };
    }
    if (path === "/api/onboard") {
      const pk = lower(body!.pk as string) as Hex;
      const account = lower(identityV3(pk).address);
      const deployed = this.chain.code.has(account);
      const missing = body!.deploy !== false && !deployed;
      const poor = this.chain.held(USDC, account) < 1_000_000n;
      if (!missing && !poor) return { status: 200, body: { account, created: false } };
      if (this.onboardRefuses?.(account)) return refuse({ error: "Too many new wallets from this network today.", code: "onboard-limit", status: 429 });
      if (missing) this.chain.deploy(pk, 0n);
      if (poor) this.chain.give(USDC, account, this.chain.held(USDC, account) + 100_000_000n);
      this.chain.head++;
      return { status: 200, body: { account, created: missing } };
    }
    if (path === "/api/sponsor" && method === "GET") {
      const t = terms();
      return {
        status: 200,
        body: { network: this.network, mode: this.mode, sponsor: t.sponsor, usdc: t.usdc, usdcPerEth: String(t.usdcPerEth), maxFeeWei: String(t.maxFeeWei), topUpFeeWei: String(t.topUpFeeWei) },
      };
    }
    if (path === "/api/sponsor") {
      if (this.mode !== "pay") return refuse({ error: "The sponsor does not co-sign.", code: "sponsor-off", status: 503 });
      const tx = decodeHegota(body!.tx as Hex);
      assert.deepEqual(tx.frames.slice(2, 4).map((f) => [f.mode, f.flags]), [[1, 2], [1, 1]], "only_verify, then pay");
      assert(verifyHegota(tx)[0], "the account's proof verifies before the sponsor is asked");
      return refuse(this.refusal ?? { error: "no key offline", status: 500 });
    }
    if (path === "/api/station") return this.station(body!.tx as Hex, refuse, body!.held as string | undefined);
    if (path === "/api/recovery") {
      const id = (body?.id as string) ?? url.searchParams.get("id");
      const records = this.recovery.get(id) ?? [];
      if (!body) return records.length ? { status: 200, body: { records } } : { status: 404, body: { error: "no recovery record for this passkey" } };
      const record = body.record as { account: Address };
      this.recovery.set(id, [...records.filter((r) => r.account !== record.account), record]);
      return { status: 200, body: { ok: true } };
    }
    return { status: 404, body: { error: "not served offline" } };
  }
  private station(raw: Hex, refuse: (r: Refusal) => { status: number; body: unknown }, held?: string) {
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
    let topUp: bigint;
    try {
      const { code, nonce } = this.chain;
      const state = { code: code.get(account) ?? "0x", signer: this.chain.signerOf(account), nonce: nonce.get(account) ?? 0n, usdcBalance: this.chain.held(USDC, account), balance: this.chain.ethOf(account) } as const;
      ({ topUp } = checked(() => checkStationV3(tx, { ...terms(), ...state, chainId: network.chainId, maxTipWei: SPONSOR_MAX_TIP_WEI })));
      if (topUp) checkPrice(tx, this.chain.baseFee);
    } catch (e) {
      if (!(e instanceof ServiceRefusal)) throw e;
      return refuse({ error: e.message, code: e.code, status: e.status });
    }
    const eth = this.chain.ethOf(account);
    if (held !== undefined && eth > BigInt(held) && eth !== tx.maxFee + tx.frames.reduce((s, f) => s + f.value, 0n)) return refuse({ error: "the account holds more test ETH than this transaction was priced for", code: "richer", status: 409 });
    // What is already on its way counts; what has landed is in the balance.
    const extra = topUp - this.owed.filter((o) => o.to === account).reduce((s, o) => s + o.amount, 0n);
    const hash = sigHash(tx);
    if (extra <= 0n) return { status: 200, body: { account, hash, topUp: { sent: false } } };
    this.owed.push({ to: account, amount: extra, raw, hash: keccak256(hash) });
    if (!this.slow) this.land();
    return { status: 200, body: { account, hash, topUp: { sent: true, hash: keccak256(hash), amount: String(extra) } } };
  }
}

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
/** Answers one request to the wallet's API, or to the node itself, which the extension asks directly. */
export async function answer(route: Route, chain: Chain, services: Services) {
  const request = route.request();
  const url = new URL(request.url());
  // A page that has gone away takes no answer.
  const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", headers: cors, body: JSON.stringify(body) }).catch(() => undefined);
  if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  const body = request.method() === "GET" ? null : request.postDataJSON();
  const named = request.headers()[NETWORK_HEADER];
  const direct = url.origin === new URL(network.rpc).origin;
  if (direct ? named !== undefined : named !== services.network && !(url.pathname === "/api/sponsor" && request.method() === "GET")) {
    // Sent to the node itself, the header would make a browser ask the node for permission first, which it does not give.
    assert(!direct, "the node is told which network the wallet is for");
    return json(url.pathname === "/api/hegota" ? { jsonrpc: "2.0", id: null, error: { code: -32600, message: MOVED_MESSAGE } } : { error: MOVED_MESSAGE, code: "network-moved" }, 409);
  }
  if (url.pathname === "/api/hegota" || direct) {
    chain.requests++;
    const one = ({ id, method, params }: { id: number; method: string; params?: unknown[] }) => {
      try {
        return { jsonrpc: "2.0", id, result: chain.rpc(method, params ?? []) };
      } catch (e) {
        return { jsonrpc: "2.0", id, error: { code: (e as { code?: number }).code ?? -32000, message: (e as Error).message } };
      }
    };
    // The relay's own rule: nothing is sent, and at most 20 calls go, in one request.
    if (Array.isArray(body) && (body.length > 20 || body.some((c) => c.method === "eth_sendRawTransaction"))) return json({ error: { code: -32600, message: "Unsupported Hegotá request" } }, 400);
    return json(Array.isArray(body) ? body.map(one) : one(body));
  }
  const r = services.answer(request.method(), url, body);
  return json(r.body, r.status);
}
/** Serves the built site and its API to a browser profile. `rewrite` changes a script first, for a site built for another network. */
export async function serve(context: BrowserContext, chain: Chain, services: Services, errors: string[], rewrite?: (js: string) => string) {
  assert(existsSync(DIST + "/app.html"), "build the app first: pnpm --filter app build");
  assert.equal(keccak256(CREATE2_DEPLOYER_RUNTIME), CREATE2_DEPLOYER_CODE_HASH);
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      errors.push("Unexpected request " + url.href);
      return route.abort();
    }
    if (url.pathname.startsWith("/api/")) return answer(route, chain, services);
    const path = DIST + (["/app", "/", "/connect", "/pay"].includes(url.pathname) ? "/app.html" : url.pathname);
    if (rewrite && path.endsWith(".js")) return route.fulfill({ contentType: "text/javascript", body: rewrite(await readFile(path, "utf8")) });
    return route.fulfill({ path });
  });
}
/** Fills in a new password on the screen that offers a passkey or a password, and confirms `action`. */
export async function choosePassword(page: Page, action: string, password = PASSWORD) {
  // Passkey detection settles first: without a platform authenticator the form switches to a password on its own.
  await page.locator("#vault-password").or(page.getByRole("button", { name: /with Face ID$/, disabled: false })).first().waitFor();
  if (!(await page.locator("#vault-password").isVisible())) await page.getByText("Use a password instead").click();
  await page.locator("#vault-password").fill(password);
  await page.locator("#vault-confirm").fill(password);
  await page.getByRole("button", { name: action + " with a password", exact: true }).first().click();
}
/** The open account's address, once nothing is loading or being secured. */
export const opened = async (page: Page, timeout = 240_000) =>
  lower((await page.getByRole("button", { name: "Copy wallet address", exact: true }).first().getAttribute("title", { timeout }))!);

export type Entry = { hash: Hex; raw?: Hex; kind: string; status: string; via?: string; fee?: string; label: string; nonce: string; seen?: string };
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
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const device = new Device(context, page);
    page.setDefaultTimeout(60_000);
    page.on("pageerror", (e) => device.errors.push(e.message));
    await serve(context, chain, services, device.errors);
    return device;
  }
  click = (name: string | RegExp) => this.page.getByRole("button", { name, exact: typeof name === "string" }).first().click();
  see = (text: string | RegExp, timeout?: number) => this.page.getByText(text).first().waitFor({ timeout });
  /** Opens a screen as a new visit does. */
  async visit(hash = "", account?: number) {
    await this.page.goto(origin + "/app" + (account ? "?account=" + account : "") + hash);
    await this.page.reload();
  }
  async create(wrongFirst = false) {
    await this.visit();
    await this.click("Create a new wallet");
    const phrase = await readPhrase(this.page);
    await confirmPhrase(this.page, phrase, wrongFirst);
    await choosePassword(this.page, "Create");
    return { phrase, address: await this.address() };
  }
  async restore(phrase: string) {
    await this.visit();
    await this.click("Restore with recovery phrase");
    await this.page.locator("#restore-phrase").fill(phrase);
    await this.click("Continue");
    await choosePassword(this.page, "Restore");
  }
  address = () => opened(this.page);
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
const pks = new Map<string, Hex>();
/** Takes seconds, and this process also answers the wallet's requests: ask for a key before the wallet is waiting. */
export async function pkOf(phrase: string, path: number, index: number) {
  const name = [phrase, path, index].join();
  const known = pks.get(name);
  if (known) return known;
  const d = await phraseDeriver(phraseToEntropy(phrase));
  const pk = toHex(new LeanSphincs(Uint8Array.from(Buffer.from(d.at(path, index).slice(2), "hex"))).publicKey);
  d.wipe();
  pks.set(name, lower(pk) as Hex);
  return lower(pk) as Hex;
}
export const launch = () => chromium.launch({ channel: "chromium", headless: true });
