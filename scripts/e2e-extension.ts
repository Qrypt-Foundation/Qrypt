// The Chrome extension as a Hegotá wallet, live on the Hegotá network in networks.json, in a fresh Chromium profile: create and onboard through the
// local /api/onboard, a sponsored payment from the toolbar popup, a dapp connecting over EIP-6963, a personal_sign and an
// eth_signTypedData_v4 whose signatures the account accepts through ERC-1271, a dapp eth_sendTransaction, and a request
// that arrives while the wallet is locked.
// Needs the extension built against a local API and a dev server serving /api and the demo dapp:
//   VITE_API_BASE=http://localhost:5181 pnpm --filter app build:extension
//   SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5181
// QRYPT_DAPP is that server (default http://localhost:5181). Evidence and screenshots go to QRYPT_SHOTS.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright";
import { encodeFunctionData, getAddress, hashMessage, hashTypedData, parseAbi, stringToHex, type Address, type Hex } from "viem";
import { extensionUrl, launchWithExtension } from "./lib/extension-browser.ts";
import { chainIdHex, network } from "../packages/protocol/src/networks.ts";
import { read, waitReceipt } from "./lib/hegota-live.ts";
import {
  SHOTS,
  SPONSOR,
  USDC,
  balanceOf,
  button,
  click,
  create,
  deployed,
  evidence,
  ethOf,
  go,
  shot,
  step,
  summary,
  unlock,
  until,
  watch,
} from "./lib/hegota-wallet-e2e.ts";

const DAPP = process.env.QRYPT_DAPP ?? "http://localhost:5181";
const TIP_JAR = getAddress("0x000000000000000000000000000000000000dEaD");
const erc1271 = parseAbi(["function isValidSignature(bytes32,bytes) view returns (bytes4)"]);

/** Does the account accept `signature` for `digest`? Asked of the node directly, not through the wallet. */
const accepts = async (account: Address, digest: Hex, signature: Hex) =>
  (await read<Hex>("eth_call", { to: account, data: encodeFunctionData({ abi: erc1271, functionName: "isValidSignature", args: [digest, signature] }) }, "latest")).slice(0, 10) ===
  "0x1626ba7e";

/** Runs `trigger`, then clicks `name` in the approval window the extension opens (unlocking it first if asked). */
async function approveIn(context: BrowserContext, name: string, trigger: () => Promise<unknown>, opts: { text?: string | RegExp; shotName?: string } = {}) {
  const opened = context.waitForEvent("page", { predicate: (p) => p.url().includes("approve.html"), timeout: 30_000 });
  void trigger().catch(() => undefined);
  const win = await opened;
  const approve = button(win, name);
  await approve.waitFor({ timeout: 60_000 });
  if (opts.text) await win.getByText(opts.text).first().waitFor();
  if (opts.shotName) await shot(win, opts.shotName);
  await approve.click();
  return win;
}

/** The newest wallet activity the extension recorded for `account`, from its own storage. */
const journal = (page: Page, account: Address) =>
  page.evaluate((who) => {
    const key = Object.keys(localStorage).find((k) => k.endsWith(".activity." + who));
    return key ? (JSON.parse(localStorage.getItem(key)!) as { hash: Hex; status: string; kind: string; fee?: string; block?: number }[]) : [];
  }, account);

const { context, id, worker } = await launchWithExtension();
const errors = watch(context);
let current: Page | undefined;
try {
  // 1. Create and onboard in the wallet tab.
  const tab = (current = await context.newPage());
  await tab.setViewportSize({ width: 1200, height: 800 });
  const { pk, address, onboard } = await create(tab, { url: extensionUrl(id, "wallet.html") });
  await deployed(address);
  await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);
  assert.equal(await ethOf(address), 0n);
  step("created in the extension and onboarded: deployed, 100 test USDC, zero ETH", { address, pk: pk.slice(0, 10) + "…", onboard, shot: await shot(tab, "x1-wallet-tab") });

  // 2. The toolbar popup: balances, then a sponsored payment from a zero-ETH account.
  const popup = (current = await context.newPage());
  await popup.setViewportSize({ width: 360, height: 600 });
  await popup.goto(extensionUrl(id, "popup.html"));
  await button(popup, "Copy wallet address").waitFor({ timeout: 60_000 });
  await popup.getByText("100.00").first().waitFor({ timeout: 60_000 });
  step("the popup shows the account and its test USDC", { shot: await shot(popup, "x2-popup") });
  await go(popup, "Send");
  await popup.locator("#asset").getByRole("button", { name: "USDC", exact: true }).click();
  await popup.locator("#send-to").fill(TIP_JAR);
  await popup.locator("#send-amount").fill("1");
  await click(popup, "Review payment");
  await popup.getByText(/Network fee [0-9.]+ test USDC/).waitFor();
  const sponsorBefore = await balanceOf(USDC, SPONSOR);
  await click(popup, "Sign and send");
  const sent = await until("the popup payment to settle", async () => {
    const [latest] = await journal(tab, address);
    return latest && latest.status !== "pending" && latest;
  }, 300_000);
  assert.equal(sent.status, "included", JSON.stringify(sent));
  const payment = await waitReceipt(sent.hash);
  assert.equal(payment.payer?.toLowerCase(), address.toLowerCase(), "the account paid its own gas with the station's test ETH");
  assert((await balanceOf(USDC, SPONSOR)) > sponsorBefore, "the sponsor was repaid in test USDC");
  step("popup sent 1 test USDC, topped up by the gas station and repaid in test USDC", { ...summary(payment), fee: sent.fee, shot: await shot(popup, "x3-popup-sent") });
  await popup.close();

  // 3. A dapp finds the extension through EIP-6963 and connects; the approval opens in the extension's own window.
  const dapp = (current = await context.newPage());
  await dapp.goto(DAPP + "/dapp");
  const qrypt = dapp.locator("[data-slot=item]").filter({ has: dapp.getByText("Qrypt", { exact: true }) });
  await qrypt.waitFor({ timeout: 15_000 });
  await approveIn(context, "Connect", () => qrypt.getByRole("button", { name: "Connect" }).click(), { shotName: "x4-approve-connect" });
  await dapp.getByText("Connected through Qrypt").waitFor({ timeout: 30_000 });
  assert.equal(await dapp.evaluate(() => (window as unknown as { qrypt: { request(a: { method: string }): Promise<string> } }).qrypt.request({ method: "eth_chainId" })), chainIdHex);
  step("dapp found Qrypt through EIP-6963, connected, and eth_chainId is " + chainIdHex, { shot: await shot(dapp, "x5-dapp-connected") });

  // 4. personal_sign through the dapp's own button: the dapp checks it with ERC-1271 over the extension's RPC.
  const signApproval = await approveIn(context, "Sign message", () => dapp.getByRole("button", { name: "Sign a message" }).click(), {
    text: "Signing records your approval onchain",
    shotName: "x6-approve-sign",
  });
  const approvalText = await signApproval.locator("pre").innerText().catch(() => "");
  await dapp.getByText(/The account (accepted|rejected) the signature/).waitFor({ timeout: 300_000 });
  assert.equal(await dapp.getByText("The account accepted the signature (ERC-1271).").count(), 1);
  step("dapp personal_sign: the account accepted the signature (ERC-1271)", { reviewed: approvalText.slice(0, 160), shot: await shot(dapp, "x7-dapp-signed") });

  // 5. The same checks from this script, against the node: personal_sign and eth_signTypedData_v4 straight from the provider.
  type Provider = { request(a: { method: string; params: unknown[] }): Promise<string> };
  const message = "Qrypt extension check " + Date.now();
  let personal: Hex | undefined;
  await approveIn(
    context,
    "Sign message",
    async () => {
      personal = (await dapp.evaluate(([m, a]) => (window as unknown as { qrypt: Provider }).qrypt.request({ method: "personal_sign", params: [m, a] }), [stringToHex(message), address])) as Hex;
    },
    { text: message },
  );
  await until("the personal_sign signature", async () => personal);
  assert(await accepts(address, hashMessage(message), personal!), "personal_sign signature rejected by the account");
  step("personal_sign signature accepted by isValidSignature at the node", { message, signature: personal!.slice(0, 18) + "…" });

  const typed = {
    domain: { name: "Qrypt e2e", version: "1", chainId: Number(network.chainId) },
    types: { Mail: [{ name: "to", type: "address" }, { name: "contents", type: "string" }] },
    primaryType: "Mail",
    message: { to: TIP_JAR, contents: "hello " + Date.now() },
  } as const;
  let typedSig: Hex | undefined;
  await approveIn(
    context,
    "Sign message",
    async () => {
      typedSig = (await dapp.evaluate(([a, t]) => (window as unknown as { qrypt: Provider }).qrypt.request({ method: "eth_signTypedData_v4", params: [a, t] }), [address, JSON.stringify(typed)])) as Hex;
    },
    { text: /Sign Mail for Qrypt e2e/, shotName: "x8-approve-typed" },
  );
  await until("the typed-data signature", async () => typedSig);
  assert(await accepts(address, hashTypedData(typed), typedSig!), "eth_signTypedData_v4 signature rejected by the account");
  step("eth_signTypedData_v4 signature accepted by isValidSignature at the node", { signature: typedSig!.slice(0, 18) + "…" });

  // 6. eth_sendTransaction: the dapp's "Tip" button sends 0.01 test USDC; the station covers what the account's test ETH does not.
  const tipBefore = await balanceOf(USDC, TIP_JAR);
  await approveIn(context, "Sign and send", () => dapp.getByRole("button", { name: "Tip 0.01 test USDC" }).click(), {
    text: /Network fee [0-9.]+ test USDC/,
    shotName: "x9-approve-send",
  });
  const included = dapp.getByText(/Tip included in block \d+/);
  await included.waitFor({ timeout: 300_000 });
  const tip = (await journal(tab, address))[0];
  const tipReceipt = await waitReceipt(tip.hash);
  assert.equal(tipReceipt.payer?.toLowerCase(), address.toLowerCase());
  assert.equal((await balanceOf(USDC, TIP_JAR)) - tipBefore, 10_000n, "the tip arrived");
  step("dapp eth_sendTransaction: tip of 0.01 test USDC, fee repaid in test USDC", { ...summary(tipReceipt), shown: await included.textContent(), shot: await shot(dapp, "x10-dapp-tipped") });

  // 7. Locked: closing the browser session locks the wallet, so a dapp request asks for the password before it shows.
  await worker.evaluate(() => chrome.storage.session.clear());
  const lockedWin = context.waitForEvent("page", { predicate: (p) => p.url().includes("approve.html"), timeout: 30_000 });
  void dapp.getByRole("button", { name: "Sign a message" }).click();
  const locked = await lockedWin;
  await locked.getByText("Welcome back").waitFor({ timeout: 15_000 });
  await shot(locked, "x11-approve-locked");
  await unlock(locked);
  await button(locked, "Sign message").waitFor({ timeout: 60_000 });
  await locked.close();
  step("a request while locked asks for the password first, then shows the message", {});

  assert.deepEqual(errors, []);
  writeFileSync(join(SHOTS, "evidence-extension.json"), JSON.stringify(evidence, null, 1));
  console.log("PASS live Hegotá extension; evidence in " + SHOTS);
} catch (err) {
  for (const p of context.pages()) {
    const text = await p.locator("body").innerText().catch(() => "");
    console.error(`--- ${p.url()}\n${text.replace(/\n+/g, " | ").slice(-900)}`);
  }
  if (current && !current.isClosed()) await current.screenshot({ path: join(SHOTS, "failure-extension.png"), fullPage: true }).catch(() => undefined);
  writeFileSync(join(SHOTS, "evidence-extension.json"), JSON.stringify(evidence, null, 1));
  console.error("FAIL", err);
  process.exitCode = 1;
} finally {
  await context.close();
}
