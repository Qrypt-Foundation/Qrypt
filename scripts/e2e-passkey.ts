// Passkey recovery for the Hegotá wallet, live on devnet-0, with Chromium's virtual WebAuthn authenticator (PRF) as
// Face ID: create with Face ID, save passkey recovery, refuse a forged upload, wipe the browser and recover the same
// account, then change the key, save recovery again, wipe, and recover the rotated key at the same address and pay.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180 (BLOB_READ_WRITE_TOKEN from .env.local).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import {
  FILE_PASSWORD,
  RECIPIENT,
  SHOTS,
  SPONSOR,
  USDC,
  WALLET,
  balanceOf,
  button,
  click,
  create,
  deployed,
  evidence,
  faceId,
  go,
  shot,
  signAndSettle,
  step,
  summary,
  until,
  watch,
} from "./lib/hegota-wallet-e2e.ts";

async function saveRecovery(p: Page) {
  await go(p, "Backup");
  const put = p.waitForResponse((r) => r.url().endsWith("/api/recovery") && r.request().method() === "PUT", { timeout: 120_000 });
  await click(p, "Save passkey recovery");
  const res = await put;
  assert.equal(res.status(), 200, await res.text());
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
  return (await button(p, "Copy wallet address").getAttribute("title", { timeout: 180_000 }))!;
}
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
  await deployed(address);
  await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);
  const vault = await p.evaluate(() => Object.entries(localStorage).find(([k]) => k.endsWith(".vault"))?.[1] ?? "");
  assert(vault.includes('"byTouchId"') && !vault.includes('"byPassword":{'), "the vault is passkey-only");
  step("created with Face ID (virtual authenticator, PRF); the key is sealed under the passkey only", { address });

  const saved = await saveRecovery(p);
  assert.equal(saved.record.account.toLowerCase(), address.toLowerCase());
  step("saved passkey recovery; the record names the account", { id: saved.id });

  const forged = await p.evaluate(async (record) => {
    const res = await fetch("/api/recovery", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "0x" + "ab".repeat(32), record, ts: Date.now(), auth: { pk: "0x" + "11".repeat(36), signature: "0x" + "00".repeat(5646) } }),
    });
    return res.status;
  }, saved.record);
  assert(forged === 401 || forged === 403, "forged upload answered " + forged);
  step("a recovery upload not signed by the account's key is refused", { status: forged });

  assert.equal(await wipeAndRecover(p), address);
  step("wiped all site storage and recovered the same account with Face ID", { shot: await shot(p, "p1-recovered") });
  let r = await pay(p, address);
  step("paid 0.1 test USDC from the recovered wallet", summary(r.receipt));

  // Change the key: afterwards the key no longer derives the address, so recovery must carry it.
  await go(p, "Rotate key");
  await click(p, "Prepare new key");
  await p.getByLabel("Backup password").fill(FILE_PASSWORD);
  const download = p.waitForEvent("download");
  await click(p, "Download backup");
  await p.getByLabel("Reopen backup file").setInputFiles(await (await download).path());
  await click(p, "Verify backup");
  await p.getByText("Review key change").waitFor();
  r = await signAndSettle(p, address);
  step("changed the signing key", summary(r.receipt));
  await until("the wallet to adopt the new key", async () => {
    await p.reload();
    await button(p, "Copy wallet address").waitFor();
    return (await p.getByText("This key no longer controls").count()) === 0;
  });
  await saveRecovery(p);
  assert.equal(await wipeAndRecover(p), address);
  r = await pay(p, address);
  assert.equal(r.receipt.payer?.toLowerCase(), SPONSOR.toLowerCase());
  step("saved recovery again, wiped, recovered the rotated key at the same address and paid", {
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
