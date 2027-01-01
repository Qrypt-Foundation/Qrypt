// Passkey recovery for the Hegotá wallet, live on the Hegotá network in networks.json, with Chromium's virtual WebAuthn authenticator (PRF) as
// Face ID: create with Face ID, save passkey recovery (the phrase's entropy, sealed under the passkey), refuse a forged
// upload, wipe the browser and recover the same account (the wallet finds the onchain key and secures a fresh one first),
// then rotate the key, save recovery again, wipe, and recover once more at the same address and pay.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180 (BLOB_READ_WRITE_TOKEN from .env.local).
import { forNetwork } from "../packages/protocol/src/networks.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import type { Address } from "viem";
import { PK_LEN, SIG_LEN } from "../packages/lean/hegota/protocol.ts";
import {
  RECIPIENT,
  SHOTS,
  USDC,
  WALLET,
  balanceOf,
  button,
  click,
  create,
  faucetTakes,
  evidence,
  faceId,
  go,
  keyOf,
  shot,
  signAndSettle,
  step,
  summary,
  until,
  watch,
  expectStatus,
} from "./lib/hegota-wallet-e2e.ts";

async function saveRecovery(p: Page) {
  await go(p, "Recovery phrase");
  const put = p.waitForResponse((r) => r.url().endsWith("/api/recovery") && r.request().method() === "PUT", { timeout: 120_000 });
  await click(p, "Save passkey recovery");
  const res = await put;
  await expectStatus(res, 200);
  await p.getByText("Passkey recovery saved.").waitFor();
  return res.request().postDataJSON() as { id: string; record: { account: string } };
}
async function wipeAndRecover(p: Page) {
  await p.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await p.goto(WALLET + "/app");
  await click(p, "Recover with passkey");
  // The restored account moves to a fresh key before the wallet opens.
  await p.getByText("Securing your wallet").waitFor({ timeout: 300_000 });
  return (await button(p, "Copy wallet address").getAttribute("title", { timeout: 600_000 }))!;
}
const keyHash = keyOf;
async function pay(p: Page, address: `0x${string}`) {
  await go(p, "Send");
  await p.locator("#asset").getByRole("button", { name: "USDC", exact: true }).click();
  await p.locator("#send-to").fill(RECIPIENT);
  await p.locator("#send-amount").fill("0.1");
  await click(p, "Review payment");
  return signAndSettle(p, address);
}

const browser = await chromium.launch({ channel: "chromium", headless: true });
let page: Page | undefined;
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true });
  const errors = watch(context);
  page = await context.newPage();
  const p = page;
  await p.goto(WALLET + "/app");
  await faceId(p);
  const { address } = await create(p, { passkey: true });
  assert(await faucetTakes(address), "a new account has no code, so the public faucet takes its address");
  await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);
  const vault = await p.evaluate(() => Object.entries(localStorage).find(([k]) => k.endsWith(".vault"))?.[1] ?? "");
  assert(vault.includes('"byTouchId"') && !vault.includes('"byPassword":{'), "the vault is passkey-only");
  step("created with Face ID (virtual authenticator, PRF); the key is sealed under the passkey only", { address });

  const saved = await saveRecovery(p);
  assert.equal(saved.record.account.toLowerCase(), address.toLowerCase());
  assert.equal((saved.record as { v?: number }).v, 2);
  step("saved passkey recovery; the record names the account", { id: saved.id });

  const forged = await p.evaluate(async ({ record, pkLen, sigLen, forNetwork }) => {
    const res = await fetch("/api/recovery", {
      method: "PUT",
      headers: { "content-type": "application/json", ...forNetwork },
      body: JSON.stringify({ id: "0x" + "ab".repeat(32), record, ts: Date.now(), auth: { pk: "0x" + "11".repeat(pkLen), signature: "0x" + "00".repeat(sigLen) } }),
    });
    return res.status;
  }, { record: saved.record, pkLen: PK_LEN, sigLen: SIG_LEN, forNetwork });
  assert(forged === 401 || forged === 403, "forged upload answered " + forged);
  step("a recovery upload not signed by the account's key is refused", { status: forged });

  // The account exists from its first payment on, and a recovery after that moves it to a fresh key.
  step("first payment", summary((await pay(p, address as `0x${string}`)).receipt));
  const hash0 = await keyHash(address as Address);
  assert.equal(await wipeAndRecover(p), address);
  const hash1 = await keyHash(address as Address);
  assert.notEqual(hash1, hash0, "recovery moved the account to the next key index");
  step("wiped all site storage and recovered the same account with Face ID, on a fresh key", { hash0, hash1, shot: await shot(p, "p1-recovered") });
  let r = await pay(p, address);
  step("paid 0.1 test USDC from the recovered wallet", summary(r.receipt));

  // Rotate key: the next index of the same phrase. Recovery saved before it would still find the key by scanning.
  await go(p, "Rotate key");
  await click(p, "Rotate to the next key");
  await p.getByText("Review key rotation").waitFor();
  r = await signAndSettle(p, address);
  step("rotated to the next key index", summary(r.receipt));
  await until("the wallet to adopt the new key", async () => {
    await p.reload();
    await button(p, "Copy wallet address").waitFor();
    return (await p.getByText("This key no longer controls").count()) === 0;
  });
  await saveRecovery(p);
  const hash2 = await keyHash(address as Address);
  assert.equal(await wipeAndRecover(p), address);
  assert.notEqual(await keyHash(address as Address), hash2);
  r = await pay(p, address);
  assert.equal(r.receipt.payer?.toLowerCase(), address.toLowerCase(), "the recovered account paid, from leftover test ETH or a top-up");
  step("saved recovery again, wiped, recovered at the same address (the scan found the rotated key) and paid", {
    ...summary(r.receipt),
    shot: await shot(p, "p2-recovered-rotated"),
  });
  assert.deepEqual(errors, []);
  writeFileSync(join(SHOTS, "evidence-passkey.json"), JSON.stringify(evidence, null, 1));
  console.log("PASS live passkey recovery; evidence in " + SHOTS);
} catch (e) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(SHOTS, "failure-passkey.png"), fullPage: true }).catch(() => undefined);
    console.error((await page.locator("body").innerText().catch(() => "")).slice(0, 1500));
  }
  throw e;
} finally {
  await browser.close();
}
