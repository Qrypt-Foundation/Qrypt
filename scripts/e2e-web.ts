// The website wallet's desktop dashboard, live on Hegotá devnet-0: create and onboard, pin the inspector, check the
// signing key against the account, pay, load onchain activity (token and EIP-7708 ETH transfers), back up, restore the
// backup in a fresh browser (checked against the account's onchain key), and keep the Daisugi archive readable.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { parseEther } from "viem";
import {
  FILE_PASSWORD,
  RECIPIENT,
  SHOTS,
  USDC,
  WALLET,
  balanceOf,
  button,
  click,
  create,
  deployed,
  evidence,
  fundEth,
  go,
  shot,
  signAndSettle,
  step,
  summary,
  until,
  watch,
} from "./lib/hegota-wallet-e2e.ts";

const browser = await chromium.launch({ channel: "chromium", headless: true });
let page: Page | undefined;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = watch(context);
  page = await context.newPage();
  const p = page;
  const { address } = await create(p);
  await deployed(address);
  await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);
  const funded = await fundEth(address, parseEther("0.002"));
  step("onboarded and funded 0.002 test ETH", { address, funding: funded.transactionHash });

  await go(p, "Under the hood");
  await click(p, "Keep open beside wallet");
  await p.reload();
  await go(p, "Send");
  await p.locator('section[aria-label="Under the hood"]').getByText("leanSPHINCS").first().waitFor();
  await p.locator('section[aria-label="Under the hood"]').getByRole("button", { name: "Check signing key" }).click();
  await p.getByText("Your signing key controls this account").waitFor({ timeout: 120_000 });
  step("pinned the inspector beside Send; the signing key matches the account onchain");

  await p.locator("#asset").getByRole("button", { name: "USDC", exact: true }).click();
  await p.locator("#send-to").fill(RECIPIENT);
  await p.locator("#send-amount").fill("2");
  await click(p, "Review payment");
  const r = await signAndSettle(p, address);
  step("paid 2 test USDC", { ...summary(r.receipt), fee: r.attempt.fee });

  await go(p, "Activity");
  await p.getByText("Onchain activity").click();
  await click(p, "Load transfers");
  await p.getByText(/Sent 2 USDC to/).waitFor();
  await p.getByText(/Received 100 USDC from/).waitFor();
  await p.getByText(/Received 0.002 ETH from/).waitFor();
  step("onchain activity lists USDC and EIP-7708 ETH transfers", { shot: await shot(p, "w1-activity") });

  await go(p, "Backup");
  await p.getByLabel("Backup password").fill(FILE_PASSWORD);
  const download = p.waitForEvent("download");
  await click(p, "Download backup");
  const file = await (await download).path();
  await p.getByLabel("Reopen backup file").setInputFiles(file);
  await click(p, "Verify backup");
  await p.getByText("Backup verified").waitFor();
  step("downloaded and verified an encrypted backup");

  const fresh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const q = await fresh.newPage();
  await q.goto(WALLET + "/app");
  await click(q, "Restore from a backup");
  await q.locator("#restore-file").setInputFiles(file);
  await q.locator("#restore-password").fill(FILE_PASSWORD);
  await click(q, "Continue");
  const dialog = q.getByRole("dialog");
  // Wait until passkey detection settles: without a platform authenticator the form switches to a password on its own.
  await dialog.locator("#vault-password").or(dialog.getByRole("button", { name: /with Face ID$/, disabled: false })).first().waitFor();
  if (!(await dialog.locator("#vault-password").isVisible())) await dialog.getByText("Use a password instead").click();
  await dialog.locator("#vault-password").fill("e2e-device-password");
  await dialog.locator("#vault-confirm").fill("e2e-device-password");
  await click(q, "Restore with a password");
  assert.equal(await button(q, "Copy wallet address").getAttribute("title", { timeout: 120_000 }), address);
  step("restored the backup in a fresh browser: same account", { shot: await shot(q, "w2-restored") });
  await fresh.close();

  await p.goto(WALLET + "/app?profile=daisugi");
  await p.getByText("Daisugi archive", { exact: true }).waitFor();
  step("the Daisugi archive still opens separately");
  assert.deepEqual(errors, []);
  writeFileSync(join(SHOTS, "evidence-web.json"), JSON.stringify(evidence, null, 1));
  console.log("PASS live desktop dashboard; evidence in " + SHOTS);
} catch (e) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(SHOTS, "failure-web.png"), fullPage: true }).catch(() => undefined);
    console.error((await page.locator("body").innerText().catch(() => "")).slice(0, 1500));
  }
  throw e;
} finally {
  await browser.close();
}
