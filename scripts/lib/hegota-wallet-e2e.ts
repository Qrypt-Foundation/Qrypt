// Shared steps for the live Hegotá wallet e2e scripts. They drive the real UI at QRYPT_WALLET (a `vite` dev server with
// SPONSOR_KEY and ONBOARD_KEY set, so /api/* runs locally) against the live Hegotá network in networks.json. Keys never print.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page, Response } from "playwright";
import { erc20Abi, encodeFunctionData, getAddress, pad, toEventSelector, toHex, type Address, type Hex } from "viem";
import { deployment } from "../../packages/protocol/src/deployment.ts";
import { RUNTIME_V3, SIGNER_CALLDATA, decodeSigner, identityV3 } from "../../packages/protocol/src/hegota-account/index.ts";
import { LeanSphincs } from "../../packages/lean/hegota/protocol.ts";
import { phraseDeriver, phraseToEntropy } from "../../app/src/lib/hegota/phrase.ts";
import { profile } from "../../app/src/lib/hegota/profile.ts";
import { eoa, read, waitReceipt, walletOf, type Receipt } from "./hegota-live.ts";

export const WALLET = process.env.QRYPT_WALLET ?? "http://localhost:5180";
export const USDC = getAddress(deployment.usdc);
export const TEUR = getAddress(deployment.tokens[0].address);
export const SPONSOR = getAddress(deployment.sponsor);
export const RECIPIENT = eoa("probe-recipient").account.address;
export const SHOTS = process.env.QRYPT_SHOTS ?? join(".qpay", "e2e-hegota", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(SHOTS, { recursive: true, mode: 0o700 });
export const evidence: Record<string, unknown>[] = [];
export const step = (msg: string, data: Record<string, unknown> = {}) => {
  console.log("- " + msg + (Object.keys(data).length ? " " + JSON.stringify(data) : ""));
  evidence.push({ step: msg, ...data });
};
export const shot = async (page: Page, name: string) => {
  const path = join(SHOTS, name + ".png");
  await page.screenshot({ path, fullPage: true });
  return path;
};

/**
 * A response body, or a note after 10 s: Playwright never settles body reads for responses that pass through a service
 * worker, which the production site registers and the dev server doesn't.
 */
export const bodyOf = (r: Response) =>
  Promise.race([r.text(), new Promise<string>((res) => setTimeout(() => res("(body unavailable through the service worker)"), 10_000))]);
/** Fails with the body only when the status is wrong, so a passing check never waits on the body. */
export async function expectStatus(r: Response, status: number) {
  if (r.status() !== status) assert.fail(`${r.url()} answered ${r.status()}: ${await bodyOf(r)}`);
}

export const button = (p: Page, name: string | RegExp) => p.getByRole("button", { name, exact: typeof name === "string" });
export const click = (p: Page, name: string | RegExp) => button(p, name).first().click();
/** Desktop sidebar, or the phone tab bar. */
export async function go(p: Page, name: string) {
  const sidebar = p.locator("aside nav").getByRole("button", { name, exact: true });
  if (await sidebar.count()) return sidebar.click();
  const tabs = p.getByRole("navigation", { name: "Wallet", exact: true }).getByRole("button", { name, exact: true });
  if (await tabs.count()) return tabs.click();
  await p.goto(p.url().replace(/#.*$/, "") + "#" + name.toLowerCase());
}

export async function faceId(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    },
  });
}

/**
 * Every transaction is paid by its own account: in its own test ETH (`self`), or topped up by the gas station and repaying it
 * in test USDC (`station`).
 */
export function assertPaid(r: { attempt: Attempt; receipt: Receipt }, account: Address, via: "self" | "station") {
  assert.equal(r.attempt.via, via);
  assert.equal(r.receipt.payer?.toLowerCase(), account.toLowerCase(), "the account pays its own gas");
}

export function watch(context: BrowserContext) {
  const errors: string[] = [];
  context.on("page", (page) => page.on("pageerror", (e) => errors.push(e.message)));
  context.setDefaultTimeout(45_000);
  return errors;
}

const PASSWORD = "e2e-device-password";
/** The account address of `account'` `path` of a phrase, derived here the way the wallet does. */
export async function addressOfPhrase(phrase: string, path = 0) {
  const d = await phraseDeriver(phraseToEntropy(phrase));
  const seed = Uint8Array.from(Buffer.from(d.at(path, 0).slice(2), "hex"));
  d.wipe();
  return getAddress(identityV3(toHex(new LeanSphincs(seed).publicKey)).address);
}
/** Reads the 24 words the create or replace screen shows. */
export async function readPhrase(page: Page) {
  const items = page.getByRole("list", { name: "Recovery phrase", exact: true }).getByRole("listitem");
  await items.first().waitFor();
  const words = (await items.allInnerTexts()).map((t) => t.trim().split(/\s+/).pop()!);
  assert.equal(words.length, 24);
  return words.join(" ");
}
/** "I wrote them down", then types the three words the wallet asks for. */
export async function confirmPhrase(page: Page, phrase: string, wrongFirst = false) {
  const words = phrase.split(" ");
  await click(page, "I wrote them down");
  const inputs = page.locator("input[id^=phrase-word-]");
  await inputs.first().waitFor();
  const count = await inputs.count();
  assert.equal(count, 3);
  const positions: number[] = [];
  for (let i = 0; i < count; i++) positions.push(Number((await inputs.nth(i).getAttribute("id"))!.replace("phrase-word-", "")));
  assert(new Set(positions).size === 3, "three distinct positions");
  if (wrongFirst) {
    for (let i = 0; i < count; i++) await inputs.nth(i).fill("wrong");
    await page.getByRole("button", { name: /^(Continue|Review the move)$/ }).click();
    await page.getByText("One of those words is not right").waitFor();
  }
  for (let i = 0; i < count; i++) await inputs.nth(i).fill(words[positions[i]]);
  await page.getByRole("button", { name: /^(Continue|Review the move)$/ }).click();
  return positions;
}
async function protect(page: Page, action: string, opts: { passkey?: boolean }) {
  if (opts.passkey) {
    await click(page, action + " with Face ID");
  } else {
    // Wait until passkey detection settles: without a platform authenticator the form switches to a password on its own.
    await page.locator("#vault-password").or(page.getByRole("button", { name: /with Face ID$/, disabled: false })).first().waitFor();
    if (!(await page.locator("#vault-password").isVisible())) await page.getByText("Use a password instead").click();
    await page.locator("#vault-password").fill(PASSWORD);
    await page.locator("#vault-confirm").fill(PASSWORD);
    await click(page, action + " with a password");
  }
}
/** Creates a wallet (password, or Face ID when `passkey`): shows the phrase, verifies three words, protects it. */
export async function create(page: Page, opts: { passkey?: boolean; url?: string; wrongFirst?: boolean } = {}) {
  const onboard = page.waitForRequest((r) => r.url().endsWith("/api/onboard") && r.method() === "POST", { timeout: 180_000 });
  const onboarded = page.waitForResponse((r) => r.url().endsWith("/api/onboard"), { timeout: 240_000 });
  await page.goto(opts.url ?? WALLET + "/app");
  await click(page, "Create a new wallet");
  const phrase = await readPhrase(page);
  await confirmPhrase(page, phrase, opts.wrongFirst);
  await protect(page, "Create", opts);
  const pk = (await onboard).postDataJSON().pk as Hex;
  const response = await onboarded;
  const body = await bodyOf(response).then((t) => JSON.parse(t)).catch(() => ({}));
  const address = getAddress(await button(page, "Copy wallet address").getAttribute("title", { timeout: 180_000 }) ?? "");
  // Nothing can be sent until onboarding has sent the test USDC and the wallet has seen it.
  await page.getByText("Setting up your account").waitFor({ state: "detached", timeout: 240_000 });
  return { pk, address, phrase, onboard: { status: response.status(), ...body } };
}
/** Restores from the 24 words on a page with no wallet. Waits for the wallet, through "Securing your wallet" when it shows. */
export async function restoreWithPhrase(page: Page, phrase: string, opts: { passkey?: boolean; url?: string } = {}) {
  if (opts.url) await page.goto(opts.url);
  await click(page, "Restore with recovery phrase");
  await page.locator("#restore-phrase").fill(phrase);
  await click(page, "Continue");
  await protect(page, "Restore", opts);
  return openedWallet(page);
}
/** The wallet's address once it is open and no longer securing a restored key. */
export async function openedWallet(page: Page) {
  return getAddress((await button(page, "Copy wallet address").getAttribute("title", { timeout: 600_000 })) ?? "");
}
export async function unlock(page: Page) {
  await page.locator("#unlock-password").fill(PASSWORD);
  await click(page, "Unlock with password");
}

/** Shows the open wallet's 24 words, which takes the device password again, and reads them. */
export async function showPhrase(page: Page) {
  await click(page, "Show my recovery phrase");
  await page.locator("#unlock-password").fill(PASSWORD);
  await click(page, "Show with password");
  return readPhrase(page);
}

/** Test USDC this very transaction repaid the sponsor, whatever other suites do at the same time. */
export async function repaidIn(r: Receipt): Promise<bigint> {
  const logs = await read<{ transactionHash: Hex; data: Hex }[]>("eth_getLogs", {
    blockHash: r.blockHash,
    address: USDC,
    topics: [toEventSelector("Transfer(address,address,uint256)"), null, pad(SPONSOR, { size: 32 })],
  });
  return logs.filter((l) => l.transactionHash === r.transactionHash).reduce((sum, l) => sum + BigInt(l.data), 0n);
}
export const balanceOf = async (token: Address, who: Address) =>
  BigInt(await read("eth_call", { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [who] }) }, "latest"));
export const ethOf = async (who: Address) => BigInt(await read("eth_getBalance", who, "latest"));
export async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 180_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw Error("Timed out waiting for " + what);
}
/** The rule of the network's public faucet, which turns away every address with code (PoWFaucet, `denyContract`). */
export const faucetTakes = async (who: Address) => (await read<Hex>("eth_getCode", who, "latest")) === "0x";
export const deployed = (who: Address) =>
  until("deployment", async () => (await read<Hex>("eth_getCode", who, "latest")).toLowerCase() === RUNTIME_V3.toLowerCase());
/** The account's current key, the raw 40 bytes `signer()` returns. */
export const keyOf = async (account: Address) => decodeSigner(await read<Hex>("eth_call", { to: account, data: SIGNER_CALLDATA }, "latest")).key;


type Attempt = { hash: Hex; kind: string; status: string; label: string; block?: number; fee?: string; via?: "self" | "sponsor" | "station" };
const journal = (page: Page, address: Address) =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]") as Attempt[], profile + ".activity." + getAddress(address));
/** Signs the open review and waits for the wallet to settle the new transaction from its receipt. */
export async function signAndSettle(page: Page, address: Address, expect: "included" | "failed" = "included") {
  const before = (await journal(page, address))[0]?.hash;
  await click(page, "Sign and send");
  const attempt = await until(
    "the wallet to settle the transaction",
    async () => {
      const latest = (await journal(page, address))[0];
      return latest && latest.hash !== before && latest.status !== "pending" && latest;
    },
    300_000
  );
  assert.equal(attempt.status, expect, JSON.stringify(attempt));
  const receipt = await waitReceipt(attempt.hash, 60_000);
  return { attempt, receipt };
}
export const frames = (r: Receipt) => r.frameReceipts?.map((f) => f.outcome ?? Number(f.status)).join(",");
export const summary = (r: Receipt) => ({
  tx: r.transactionHash,
  block: Number(r.blockNumber),
  status: r.status,
  payer: r.payer,
  frames: frames(r),
});

export async function fundEth(to: Address, value: bigint) {
  const hash = await walletOf(eoa("deployer").key).sendTransaction({ to, value });
  const r = await waitReceipt(hash);
  assert.equal(r.status, "0x1");
  return r;
}

