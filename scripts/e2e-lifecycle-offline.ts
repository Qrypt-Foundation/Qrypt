// The life of a wallet across devices, tabs and networks, offline: scripts/lib/offline-chain.ts serves the built wallet
// and an in-memory chain. Each check is a scenario from the PR #1 review (findings W1, W2, W3, W6, W7, W9 and W13).
//   pnpm test:lifecycle:offline            all of them, after a build
//   tsx scripts/e2e-lifecycle-offline.ts lock relaunch     only those
//   tsx scripts/e2e-lifecycle-offline.ts 2/3               the second of three shares
// Screenshots go to QRYPT_SHOTS (default .qpay/lifecycle).
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "playwright";
import { getAddress, keccak256, type Address, type Hex } from "viem";
import { generatePhrase } from "../app/src/lib/hegota/phrase.ts";
import { profile as built } from "../app/src/lib/hegota/profile.ts";
import { STANDARD_SIGNING_LIMIT } from "../packages/lean/hegota/protocol.ts";
import { network, networkId } from "../packages/protocol/src/networks.ts";
import { confirmPhrase, faceId, readPhrase } from "./lib/hegota-wallet-e2e.ts";
import { PASSWORD, USDC, choosePassword, opened, origin, pkOf } from "./lib/offline-chain.ts";
import { pick } from "./lib/pick.ts";
import { button, chain, create, launch, restoreIn, services, storage, unlock } from "./lib/offline-wallet.ts";

const SHOTS = process.env.QRYPT_SHOTS ?? join(".qpay", "lifecycle");
mkdirSync(SHOTS, { recursive: true });
/** The storage namespace of the build under test. Name it to run these checks on an older build (QRYPT_DIST). */
const profile = process.env.QRYPT_PROFILE ?? built;
const PREFIX = "qrypt.wallet." + profile + ".";
const NEW_PASSWORD = "another-device-password";
const { browser, device, page, errors } = await launch();

const shot = async (p: Page, name: string) => {
  await p.waitForTimeout(400);
  await p.screenshot({ path: join(SHOTS, name + ".png") });
};
const item = (p: Page, name: string) => p.getByRole("menuitem", { name });
async function openMenu(p: Page) {
  await p.getByRole("button", { name: /Account \d+/ }).first().click();
  await p.getByRole("menuitem").first().waitFor();
}
const nav = (p: Page, name: string) => p.locator("aside nav").getByRole("button", { name, exact: true }).click();
const vaults = async (p: Page) => (await storage(p)).local.filter((k) => /\.\d+\.vault$/.test(k));
const sessions = async (p: Page) => (await storage(p)).session.filter((k) => k.endsWith(".session"));
const moved = (p: Page) => p.getByText("This account moved to another device").waitFor();
const journal = (account: Address) => `${profile}.activity.${getAddress(account)}`;
type Entry = { hash: string; kind: string; status: string; at: number };
const attempts = (p: Page, account: Address) =>
  p.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "[]"), journal(account)) as Promise<Entry[]>;
/** Restores a phrase on a device with no wallet, and waits until it has secured the account. */
async function restoreOn(context: BrowserContext, phrase: string) {
  const p = await page(context);
  await p.goto(origin + "/app");
  await button(p, "Restore with recovery phrase").click();
  await restoreIn(p, phrase);
  return p;
}
async function pay(p: Page) {
  await nav(p, "Send");
  await p.locator("#asset").getByRole("button", { name: "USDC", exact: true }).click();
  await p.locator("#send-to").fill("0x1111111111111111111111111111111111111111");
  await p.locator("#send-amount").fill("1");
  await button(p, "Review payment").click();
  await button(p, "Sign and send").click();
}

const checks: Record<string, () => Promise<void>> = {
  /** W1: a second device moves the account; the first one gets it back from the screen that says so. */
  async moved() {
    const first = await device();
    const p = await page(first);
    const { phrase, address } = await create(p);
    await openMenu(p);
    for (const name of ["Restore with recovery phrase", "Recover with passkey", "Remove this wallet from this device"]) await item(p, name).waitFor();
    await shot(p, "menu-desktop");
    await p.keyboard.press("Escape");
    // The account exists from its first payment on.
    await pay(p);
    for (const end = Date.now() + 60_000; !chain.keys.has(address) || !chain.mined.length; await new Promise((r) => setTimeout(r, 200))) assert(Date.now() < end, "the first payment");

    const second = await restoreOn(await device(), phrase);
    assert.equal(await opened(second), address);
    assert.equal(chain.keys.get(address), await pkOf(phrase, 0, 1), "the second device moved the account to key 1");

    await p.reload();
    await moved(p);
    await button(p, "Use it on this device again").waitFor();
    await shot(p, "error-desktop");
    await p.setViewportSize({ width: 390, height: 844 });
    await shot(p, "error-phone");
    await p.setViewportSize({ width: 1280, height: 860 });
    await button(p, "Restore with recovery phrase").click();
    await restoreIn(p, phrase, NEW_PASSWORD);
    await p.waitForURL(/account=1$/);
    assert.equal(await opened(p), address);
    assert.equal(chain.keys.get(address), await pkOf(phrase, 0, 2));
    assert.deepEqual(await vaults(p), [PREFIX + "1.vault"], "the restore took the old slot, no dead one is left");
    await p.goto(origin + "/app");
    assert.equal(await opened(p), address, "and it is what /app opens");

    // The second device lost the account in turn. It takes it back without typing the words.
    await moved(second);
    await button(second, "Use it on this device again").click();
    await second.getByText("Securing your wallet…").waitFor();
    assert.equal(await opened(second), address);
    assert.equal(chain.keys.get(address), await pkOf(phrase, 0, 3));
    await p.reload();
    await moved(p);
  },

  /** W1: a forgotten password. The unlock screen leads to a restore, and the old password is gone. */
  async forgotten() {
    const p = await page(await device());
    const { phrase, address } = await create(p);
    await button(p, "Lock wallet").click();
    await p.locator("#unlock-password").waitFor();
    await shot(p, "unlock-desktop");
    await p.setViewportSize({ width: 390, height: 844 });
    await shot(p, "unlock-phone");
    await p.setViewportSize({ width: 1280, height: 860 });
    await button(p, "Restore with recovery phrase").click();
    await restoreIn(p, phrase, NEW_PASSWORD);
    assert.equal(await opened(p), address);
    assert.deepEqual(await vaults(p), [PREFIX + "1.vault"]);
    await button(p, "Lock wallet").click();
    await unlock(p);
    await p.getByText("Wrong password.").waitFor();
    await unlock(p, NEW_PASSWORD);
    assert.equal(await opened(p), address);
  },

  /** W2: two accounts and two tabs. Adding an account unlocks only that one, and Lock ends every session. */
  async lock() {
    const context = await device();
    const p = await page(context);
    const { phrase } = await create(p);
    const other = await page(context);
    await other.goto(origin + "/app");
    await unlock(other);
    await opened(other);

    await openMenu(p);
    await item(p, "Add account").click();
    await p.waitForURL(/account=2/);
    await opened(p);
    assert.deepEqual(await sessions(p), [PREFIX + "2.session"], "only the account being opened is unlocked");
    await other.locator("#unlock-password").waitFor();
    assert.deepEqual(await sessions(other), []);

    await unlock(other);
    await opened(other);
    await button(p, "Lock wallet").click();
    await p.locator("#unlock-password").waitFor();
    await other.locator("#unlock-password").waitFor();
    assert.deepEqual([...(await sessions(p)), ...(await sessions(other))], [], "no session is left in either tab");
    for (const n of [1, 2]) {
      await p.goto(origin + "/app?account=" + n);
      await p.locator("#unlock-password").waitFor();
    }

    // A restore brings back both accounts into their own slots, and leaves only the first unlocked.
    await button(p, "Restore with recovery phrase").click();
    await restoreIn(p, phrase);
    await p.waitForURL(/account=1$/);
    await opened(p);
    assert.deepEqual(await vaults(p), [PREFIX + "1.vault", PREFIX + "2.vault"]);
    assert.deepEqual(await sessions(p), [PREFIX + "1.session"]);
  },

  /** W2: the words need the password again, on the wallet and on the new phrase's account after a replacement. */
  async phrase() {
    const p = await page(await device());
    const { phrase } = await create(p);
    await nav(p, "Recovery phrase");
    await button(p, "Show my recovery phrase").click();
    await p.getByText("Confirm it is you").waitFor();
    await shot(p, "confirm-phrase-desktop");
    await p.locator("#unlock-password").fill("not the password");
    await button(p, "Show with password").click();
    await p.getByText("Wrong password.").waitFor();
    assert.equal(await p.getByRole("list", { name: "Recovery phrase", exact: true }).count(), 0);
    await p.locator("#unlock-password").fill(PASSWORD);
    await button(p, "Show with password").click();
    assert.equal(await readPhrase(p), phrase);

    await button(p, "Hide the words").click();
    await button(p, "Replace recovery phrase").click();
    await confirmPhrase(p, await readPhrase(p));
    await button(p, "Sign and send").click();
    await p.getByText("New phrase saved as Account 2").waitFor();
    assert.deepEqual(await sessions(p), [PREFIX + "1.session"], "the new phrase's account stays locked");
    await button(p, "Lock wallet").click();
    await p.goto(origin + "/app?account=2");
    await p.locator("#unlock-password").waitFor();

    // Removing the new phrase's account leaves the old phrase's alone.
    await openMenu(p);
    await item(p, "Remove this wallet from this device").click();
    await p.getByText("This deletes Account 2 and").waitFor();
    await button(p, "I have my phrase, remove it").click();
    await p.waitForURL(origin + "/app");
    assert.deepEqual(await vaults(p), [PREFIX + "1.vault"]);
  },

  /** W3: the network relaunches under its old name. The wallet opens as new and leaves the old data alone. */
  async relaunch() {
    const old = network.genesisHash.slice(2, 18);
    const now = (old[0] === "a" ? "b" : "a") + old.slice(1);
    let relaunched = false;
    const context = await device({ rewrite: (js) => (relaunched ? js.replaceAll(old, now) : js) });
    const p = await page(context);
    await create(p);
    const before = await vaults(p);
    relaunched = true;
    chain.genesis = network.genesisHash.replace(old, now) as Hex;
    services.network = networkId.replace(old, now);
    chain.code.clear();
    try {
      await p.reload();
      await button(p, "Create a new wallet").waitFor();
      const { address } = await create(p);
      assert.equal(await opened(p), address);
      const after = await vaults(p);
      assert.equal(after.length, 2);
      assert(before.every((k) => after.includes(k)), "the first network's vault is still there");
    } finally {
      chain.genesis = network.genesisHash;
      services.network = networkId;
    }
  },

  /** W1: Remove asks first, says the phrase is needed, and takes every account of that phrase with it. */
  async remove() {
    const p = await page(await device());
    const { phrase, address } = await create(p);
    await openMenu(p);
    await item(p, "Add account").click();
    await p.waitForURL(/account=2/);
    await opened(p);
    await openMenu(p);
    await item(p, "Remove this wallet from this device").click();
    await p.getByText("You need the 24-word recovery phrase to get it back.").waitFor();
    await p.getByText("This deletes Accounts 1 and 2").waitFor();
    await shot(p, "remove-desktop");
    await p.setViewportSize({ width: 390, height: 844 });
    await shot(p, "remove-phone");
    await button(p, "Keep it").click();
    await p.getByRole("alertdialog").waitFor({ state: "detached" });
    assert.equal((await vaults(p)).length, 2, "nothing goes without the confirmation");
    // The phone's menu, over the same account.
    await openMenu(p);
    await shot(p, "menu-phone");
    await item(p, "Remove this wallet from this device").click();
    await button(p, "I have my phrase, remove it").click();
    await button(p, "Create a new wallet").waitFor();
    const left = await storage(p);
    assert.deepEqual(left.local.filter((k) => /\.(vault|meta)$|\.activity\./.test(k)), []);
    assert.deepEqual(left.session, []);
    await button(p, "Restore with recovery phrase").click();
    await restoreIn(p, phrase);
    assert.equal(await opened(p), address, "the phrase brings it back");
  },

  /** W1: a passkey recovery from the unlock screen, with Chromium's virtual authenticator. */
  async passkey() {
    const p = await page(await device());
    await p.goto(origin + "/app");
    await faceId(p);
    const { address } = await create(p);
    await nav(p, "Recovery phrase");
    await button(p, "Save passkey recovery").click();
    await p.getByText("Passkey recovery saved.").waitFor();
    await button(p, "Lock wallet").click();
    await button(p, "Recover with passkey").click();
    await shot(p, "passkey-desktop");
    await button(p, "Recover").click();
    await p.waitForURL(/account=1$/);
    assert.equal(await opened(p), address);
    assert.deepEqual(await vaults(p), [PREFIX + "1.vault"]);
    await button(p, "Lock wallet").click();
    await button(p, "Unlock with Face ID").click();
    assert.equal(await opened(p), address);
  },

  /** W6: two devices restore at the same moment. Exactly one ends up in control, and the other says so. */
  async race() {
    const phrase = generatePhrase();
    const account = chain.deploy(await pkOf(phrase, 0, 0));
    chain.holding = chain.apart = true;
    const [a, b] = await Promise.all([restoreOn(await device(), phrase), restoreOn(await device(), phrase)]);
    for (const end = Date.now() + 180_000; chain.pool.length < 2; await a.waitForTimeout(500))
      assert(Date.now() < end, "both devices sent their move: " + (await Promise.all([a, b].map((p) => p.locator("main").innerText()))).join(" | "));
    const [mineA, mineB] = [await attempts(a, account), await attempts(b, account)];
    assert.notEqual(mineA[0].hash, mineB[0].hash, "each device sent its own transaction");
    chain.holding = chain.apart = false;
    const [first, second] = chain.pool;
    chain.include(first);
    assert.throws(() => chain.include(second), /nonce/);
    const [winner, loser] = chain.mined.some((m) => m.hash === mineA[0].hash) ? [a, b] : [b, a];
    assert.equal(await opened(winner), account);
    // The loser is sure only some blocks after the winner's transaction used the nonce, since a receipt can trail it.
    const blocks = setInterval(() => chain.head++, 1_000);
    await moved(loser).finally(() => clearInterval(blocks));
    assert.equal(await button(loser, "Copy wallet address").count(), 0);
    await button(loser, "Use it on this device again").click();
    assert.equal(await opened(loser), account);
    assert.equal(chain.keys.get(account), await pkOf(phrase, 0, 2));
    await moved(winner);
  },

  /** W7: a restore of an account with little history derives few keys and is quick. */
  async scan() {
    const phrase = generatePhrase();
    const account = chain.deploy(await pkOf(phrase, 0, 0));
    chain.keys.set(account, await pkOf(phrase, 0, 1));
    chain.nonce.set(account, 2n);
    const p = await page(await device());
    let workers = 0;
    p.on("worker", () => workers++);
    const start = Date.now();
    await p.goto(origin + "/app");
    await button(p, "Restore with recovery phrase").click();
    await restoreIn(p, phrase);
    await p.getByText("Securing your wallet…").waitFor({ timeout: 240_000 });
    console.log(`     found the account and its key in ${((Date.now() - start) / 1000).toFixed(1)} s`);
    await opened(p);
    console.log(`     restored and secured in ${((Date.now() - start) / 1000).toFixed(1)} s with ${workers} signer workers`);
    assert(workers <= 8, "four account addresses, one key of the scan, and the rotation's three jobs");
  },

  /** W9: a key at its signature limit refuses payments, asks for a rotation, and can still make one. */
  async limit() {
    const p = await page(await device());
    const { phrase, address } = await create(p);
    const counter = profile + ".usage." + keccak256(await pkOf(phrase, 0, 0));
    await p.evaluate(([k, n]) => localStorage.setItem(k, n), [counter, String(STANDARD_SIGNING_LIMIT - 32)]);
    await p.reload();
    await p.getByText("Your key is close to its signing limit").waitFor();
    const before = chain.mined.length;
    await pay(p);
    await p.getByText("This key has reached its signing limit.").waitFor();
    assert.equal(chain.mined.length, before, "nothing was sent");
    await p.reload();
    await button(p, "Rotate key").click();
    await button(p, "Rotate to the next key").click();
    await button(p, "Sign and send").click();
    await p.getByText("Your key is close to its signing limit").waitFor({ state: "detached", timeout: 120_000 });
    assert.equal(chain.keys.get(address), await pkOf(phrase, 0, 1));
    const held = chain.held(USDC, address);
    await pay(p);
    while (chain.held(USDC, address) > held - 1_000_000n) await p.waitForTimeout(500);
  },

  /** W13: once the wallet is open, the words are nowhere in the page's memory. */
  async memory() {
    const p = await page(await device());
    await p.goto(origin + "/app");
    await button(p, "Create a new wallet").click();
    const phrase = await readPhrase(p);
    const heap = async (of = p) => {
      const cdp = await of.context().newCDPSession(of);
      const chunks: string[] = [];
      cdp.on("HeapProfiler.addHeapSnapshotChunk", ({ chunk }) => chunks.push(chunk));
      await cdp.send("HeapProfiler.collectGarbage");
      await cdp.send("HeapProfiler.takeHeapSnapshot", {});
      await cdp.detach();
      return chunks.join("");
    };
    // The snapshot keeps the first 1024 characters of a string, more than any phrase.
    assert((await heap()).includes(phrase), "the words are in memory while they are on screen");
    await confirmPhrase(p, phrase);
    await choosePassword(p, "Create");
    await opened(p);
    await p.getByText("100.00").first().waitFor();
    await p.waitForTimeout(1000);
    assert(!(await heap()).includes(phrase), "and gone once the wallet is open");

    await nav(p, "Recovery phrase");
    await button(p, "Show my recovery phrase").click();
    await p.locator("#unlock-password").fill(PASSWORD);
    await button(p, "Show with password").click();
    assert.equal(await readPhrase(p), phrase);
    await button(p, "Hide the words").click();
    await nav(p, "Portfolio");
    await p.waitForTimeout(1000);
    assert(!(await heap()).includes(phrase), "and gone again after they were shown and hidden");

    const q = await restoreOn(await device(), phrase);
    await opened(q);
    await q.waitForTimeout(1000);
    assert(!(await heap(q)).includes(phrase), "and gone after a restore");
  },

  /** W6: the account moves away while a payment is on the review screen. This device signs nothing more for it. */
  async stale() {
    const p = await page(await device());
    const { phrase, address } = await create(p);
    const key = await pkOf(phrase, 0, 0);
    const counter = profile + ".usage." + keccak256(key);
    const used = () => p.evaluate((k) => localStorage.getItem(k), counter);
    await nav(p, "Send");
    await p.locator("#asset").getByRole("button", { name: "USDC", exact: true }).click();
    await p.locator("#send-to").fill("0x1111111111111111111111111111111111111111");
    await p.locator("#send-amount").fill("1");
    await button(p, "Review payment").click();
    await button(p, "Sign and send").waitFor();
    chain.deploy(key, 0n);
    chain.keys.set(address, await pkOf(phrase, 0, 1));
    const [before, sent] = [await used(), chain.mined.length];
    await button(p, "Sign and send").click();
    await moved(p);
    assert.equal(await used(), before, "no signature was made with the old key");
    assert.equal(chain.mined.length, sent);
  },
};

const chosen = pick(Object.keys(checks), process.argv.slice(2));
let current = "";
try {
  for (const [name, check] of Object.entries(checks)) {
    if (!chosen.includes(name)) continue;
    current = name;
    const start = Date.now();
    await check();
    assert.deepEqual(errors, []);
    for (const context of browser.contexts()) await context.close();
    console.log(`ok   ${name} (${((Date.now() - start) / 1000).toFixed(0)} s)`);
  }
  console.log("PASS wallet lifecycle, offline");
} catch (e) {
  for (const context of browser.contexts())
    for (const p of context.pages())
      console.error("---", p.url(), "\n" + (await p.locator("body").innerText().catch(() => "")).slice(0, 900));
  console.error("FAIL " + current, "page errors:", errors);
  throw e;
} finally {
  await browser.close();
}
