// Shared steps for the live Hegotá wallet e2e scripts. They drive the real UI at QRYPT_WALLET (a `vite` dev server with
// SPONSOR_KEY and ONBOARD_KEY set, so /api/* runs locally) against live Hegotá devnet-0. Keys never print.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page, Response } from "playwright";
import { erc20Abi, encodeFunctionData, getAddress, parseAbi, type Address, type Hex } from "viem";
import deployment from "../../deployments/705632405.json" with { type: "json" };
import { RUNTIME_V2 } from "../../packages/protocol/src/hegota-account/v2.ts";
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

export function watch(context: BrowserContext) {
  const errors: string[] = [];
  context.on("page", (page) => page.on("pageerror", (e) => errors.push(e.message)));
  context.setDefaultTimeout(45_000);
  return errors;
}

const PASSWORD = "e2e-device-password";
export const FILE_PASSWORD = "e2e-backup-password";
/** Creates a wallet (password, or Face ID when `passkey`), and returns its address and the public key sent to onboarding. */
export async function create(page: Page, opts: { passkey?: boolean; url?: string } = {}) {
  const onboard = page.waitForRequest((r) => r.url().endsWith("/api/onboard") && r.method() === "POST", { timeout: 180_000 });
  const onboarded = page.waitForResponse((r) => r.url().endsWith("/api/onboard"), { timeout: 240_000 });
  await page.goto(opts.url ?? WALLET + "/app");
  if (opts.passkey) {
    await click(page, "Create with Face ID");
  } else {
    // Wait until passkey detection settles: without a platform authenticator the form switches to a password on its own.
    await page.locator("#vault-password").or(page.getByRole("button", { name: /with Face ID$/, disabled: false })).first().waitFor();
    if (!(await page.locator("#vault-password").isVisible())) await page.getByText("Use a password instead").click();
    await page.locator("#vault-password").fill(PASSWORD);
    await page.locator("#vault-confirm").fill(PASSWORD);
    await click(page, "Create with a password");
  }
  const pk = (await onboard).postDataJSON().pk as Hex;
  const response = await onboarded;
  const body = await bodyOf(response).then((t) => JSON.parse(t)).catch(() => ({}));
  const address = getAddress(await button(page, "Copy wallet address").getAttribute("title", { timeout: 180_000 }) ?? "");
  return { pk, address, onboard: { status: response.status(), ...body } };
}
export async function unlock(page: Page) {
  await page.locator("#unlock-password").fill(PASSWORD);
  await click(page, "Unlock with password");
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
export const deployed = (who: Address) => until("deployment", async () => (await read("eth_getCode", who, "latest")) === RUNTIME_V2);

type Attempt = { hash: Hex; kind: string; status: string; label: string; block?: number; fee?: string };
const journal = (page: Page, address: Address) =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]") as Attempt[], "qrypt-hegota-0-58942c65b3-5646-v1.activity." + getAddress(address));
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
export const frames = (r: Receipt) => r.frameReceipts?.map((f) => Number(f.status)).join(",");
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

export const signerAbi = parseAbi(["function signer() view returns (address, bytes32)"]);
export const readFileBuffer = (path: string) => readFileSync(path);
