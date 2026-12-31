// The built extension offline: the toolbar popup, the wallet tab and a dapp page, against the in-memory chain of
// scripts/lib/offline-chain.ts. No request leaves the machine: hosts do not resolve, and the API and the node are answered
// here. Checks what the pages share: one Lock for all of them (W2), restore and remove from the popup (W1), and a
// connected-sites list per network that forgets removed accounts (W11).
// Needs `pnpm --filter app build:extension` first. Screenshots go to QRYPT_SHOTS (default .qpay/lifecycle).
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright";
import { profile } from "../app/src/lib/hegota/profile.ts";
import { deployment } from "../packages/protocol/src/deployment.ts";
import { network } from "../packages/protocol/src/networks.ts";
import { extensionUrl, launchWithExtension } from "./lib/extension-browser.ts";
import { answer, lower, opened } from "./lib/offline-chain.ts";
import { button, chain, create, restoreIn, services } from "./lib/offline-wallet.ts";

const SHOTS = process.env.QRYPT_SHOTS ?? join(".qpay", "lifecycle");
mkdirSync(SHOTS, { recursive: true });
const DAPP = "https://dapp.example";
const API = "https://www.qrypt.money";
const CONNECTED = "connected." + profile;

/** While set, the approval window waits for this before the chain answers it. */
let held: Promise<void> | undefined;

const { context, id, worker } = await launchWithExtension(["--host-resolver-rules=MAP * ~NOTFOUND"]);
const errors: string[] = [];
context.setDefaultTimeout(60_000);
context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
await context.route(/^https?:/, async (route) => {
  const { origin } = new URL(route.request().url());
  if (origin === DAPP) return route.fulfill({ contentType: "text/html", body: "<title>dapp</title>" });
  // A request of the service worker has no frame, and asking for it throws.
  if (held && !route.request().serviceWorker() && route.request().frame().url().includes("approve.html")) await held;
  if (origin === API || origin === new URL(network.rpc).origin) return answer(route, chain, services);
  errors.push("Unexpected request " + route.request().url());
  return route.abort();
});
const sessions = () =>
  worker.evaluate(async () => Object.keys(await (chrome.storage.session as unknown as { get(k: null): Promise<object> }).get(null)).filter((k) => k.endsWith(".session")));
const sites = () => worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k] as Record<string, string> | undefined, CONNECTED);
type Provider = { qrypt: { request(a: { method: string }): Promise<string[]> } };
const ask = (p: Page, method: string) => p.evaluate((m) => (window as unknown as Provider).qrypt.request({ method: m }), method);

try {
  const tab = await context.newPage();
  const { phrase, address } = await create(tab, extensionUrl(id, "wallet.html"));
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 360, height: 600 });
  await popup.goto(extensionUrl(id, "popup.html"));
  assert.equal(await opened(popup), address);
  console.log("ok   created in a tab; the popup opens the same account, unlocked");

  // A site connected on an earlier network, as an older version stored it, is not connected here.
  await worker.evaluate((o) => chrome.storage.local.set({ hegotaConnected: { [o]: "0x00000000000000000000000000000000000000a1" } }), DAPP);
  const dapp = await context.newPage();
  await dapp.goto(DAPP);
  assert.deepEqual(await ask(dapp, "eth_accounts"), []);
  /** The approval window for a request to connect. The chain does not answer it before `release`. */
  const connectHeld = async () => {
    let resolve = () => {};
    held = new Promise((r) => (resolve = r));
    const release = () => (resolve(), (held = undefined));
    const approval = context.waitForEvent("page", (p) => p.url().includes("approve.html"));
    const answer = ask(dapp, "eth_requestAccounts").catch((e: Error) => e.message);
    return { p: await approval, answer, release };
  };
  const { p: connect, answer: connecting, release } = await connectHeld();
  await button(connect, "Connect").click();
  await connect.getByText(DAPP).waitFor();
  await connect.getByText(new RegExp(address, "i")).waitFor();
  await button(connect, /Connect$/).getByRole("status").waitFor();
  await connect.waitForTimeout(500);
  assert.deepEqual(await ask(dapp, "eth_accounts"), [], "nothing leaves before the account is checked");
  release();
  assert.equal(lower((await connecting)[0]), address);
  assert.equal(lower((await ask(dapp, "eth_accounts"))[0]), address);
  assert.deepEqual(Object.keys((await sites()) ?? {}), [DAPP]);
  console.log("ok   the request can be read before the chain answers, and Connect waits for the check");
  console.log("ok   connected sites are kept per network; an earlier network's site is not connected");

  // What the approval window says about a Permit2 message, and that rejecting it signs nothing (W10).
  const field = (type: string, name: string) => ({ name, type });
  const permit = {
    types: {
      PermitSingle: [field("PermitDetails", "details"), field("address", "spender"), field("uint256", "sigDeadline")],
      PermitDetails: [field("address", "token"), field("uint160", "amount"), field("uint48", "expiration"), field("uint48", "nonce")],
    },
    primaryType: "PermitSingle",
    domain: { name: "Qrypt rewards", chainId: Number(network.chainId), verifyingContract: deployment.uniswap.permit2 },
    message: {
      details: { token: deployment.usdc, amount: String(2n ** 160n - 1n), expiration: 1_900_000_000, nonce: 0 },
      spender: "0x000000000000000000000000000000000000bEEF",
      sigDeadline: 1_900_000_000,
    },
  };
  const signing = context.waitForEvent("page", (p) => p.url().includes("approve.html"));
  const refused = dapp.evaluate(
    ([a, data]) => (window as unknown as { qrypt: { request(a: object): Promise<string> } }).qrypt.request({ method: "eth_signTypedData_v4", params: [a, data] }).catch((e: Error) => e.message),
    [address, JSON.stringify(permit)],
  );
  const approve = await signing;
  await approve.setViewportSize({ width: 420, height: 680 });
  await approve.getByText(/spend any amount of test USDC from this account, until/).waitFor();
  await approve.getByText("Check before you sign").waitFor();
  await approve.screenshot({ path: join(SHOTS, "approve-permit.png"), fullPage: true });
  await button(approve, "Reject").click();
  assert.equal(await refused, "User rejected the request.");
  console.log("ok   a Permit2 message is explained, with a warning, before it can be signed");

  await button(popup, "Lock wallet").click();
  await popup.locator("#unlock-password").waitFor();
  await tab.locator("#unlock-password").waitFor();
  assert.deepEqual(await sessions(), []);
  await button(popup, "Recover with passkey").waitFor();
  await popup.waitForTimeout(400);
  await popup.screenshot({ path: join(SHOTS, "unlock-popup.png") });
  console.log("ok   Lock in the popup locks the tab and empties the shared session storage");

  // The popup would close under a restore, so it opens the wallet's page with the dialog up.
  const restoring = context.waitForEvent("page", (p) => p.url().endsWith("wallet.html?account=1#restore"));
  await button(popup, "Restore with recovery phrase").click();
  const page = await restoring;
  await restoreIn(page, phrase, "another-device-password");
  assert.equal(await opened(page), address);
  console.log("ok   restored from the popup's unlock screen, in a tab, into the same slot");

  // The restore is not finished: another device may hold this key. Before the check nothing can be pressed, and connecting
  // is no yes to the move or its fee.
  const early = async () => {
    const asked = await connectHeld();
    await asked.p.getByText("Checking account").waitFor();
    await asked.p.waitForTimeout(500);
    assert.equal(await asked.p.getByRole("button").count(), 0);
    asked.release();
    return asked;
  };
  const agreed = () => page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.includes(".agreed.")));
  const offered = chain.offered.length;
  assert(!chain.code.has(address));
  const unfinished = await early();
  await button(unfinished.p, "Connect").click();
  assert.equal(lower((await unfinished.answer)[0]), address);
  assert.deepEqual([chain.code.has(address), chain.offered.length, await agreed()], [false, offered, []]);
  await worker.evaluate((k) => chrome.storage.local.set({ [k]: {} }), CONNECTED);
  await page.goto(extensionUrl(id, "wallet.html") + "?account=1#send");
  await page.getByText(/Network fee 0\.\d+ test USDC/).waitFor();
  const deploy = chain.deploy.bind(chain);
  chain.deploy = (...a) => (chain.fund(address, 10n ** 18n), deploy(...a));
  await button(page, "Finish restoring").click();
  await page.getByText("has changed, and nothing was charged").waitFor();
  const [yes, key] = [await agreed(), chain.keys.get(address)];
  const asking = await early();
  await button(asking.p, "Accept this fee").waitFor();
  await asking.p.waitForTimeout(500);
  assert.equal(await button(asking.p, "Connect").count(), 0);
  await button(asking.p, "Reject").click();
  assert.match(String(await asking.answer), /User rejected the request\./);
  assert.deepEqual([chain.offered.length, chain.keys.get(address), await agreed(), await sites()], [offered, key, yes, {}]);
  console.log("ok   connecting never finishes a restore, and a changed fee keeps its own yes");
  chain.deploy = deploy;
  await button(page, "Accept this fee").click();
  for (const end = Date.now() + 60_000; chain.keys.get(address) === key; await page.waitForTimeout(200)) assert(Date.now() < end, "the move to a fresh key");
  await page.goto(extensionUrl(id, "wallet.html"));
  assert.equal(await opened(page, 60_000), address);

  const again = await context.newPage();
  await again.setViewportSize({ width: 360, height: 600 });
  await again.goto(extensionUrl(id, "popup.html"));
  assert.equal(await opened(again), address);
  await again.getByRole("button", { name: /Account 1/ }).first().click();
  await again.getByRole("menuitem", { name: "Remove this wallet from this device" }).waitFor();
  await again.waitForTimeout(400);
  await again.screenshot({ path: join(SHOTS, "menu-popup.png") });
  await again.getByRole("menuitem", { name: "Remove this wallet from this device" }).click();
  await again.getByText("You need the 24-word recovery phrase to get it back.").waitFor();
  await again.waitForTimeout(400);
  await again.screenshot({ path: join(SHOTS, "remove-popup.png") });
  await button(again, "I have my phrase, remove it").click();
  await again.getByText("Create your Qrypt wallet").waitFor();
  assert.deepEqual(await ask(dapp, "eth_accounts"), [], "the site is no longer connected to it");
  assert.deepEqual(await sessions(), []);
  await button(page, "Create a new wallet").waitFor();
  console.log("ok   removed from the popup: the tab starts over and the site is disconnected");

  assert.deepEqual(errors, []);
  console.log("PASS extension, offline");
} catch (e) {
  for (const p of context.pages()) console.error("---", p.url(), "\n" + (await p.locator("body").innerText().catch(() => "")).slice(0, 700));
  console.error("page errors:", errors);
  throw e;
} finally {
  await context.close();
}
