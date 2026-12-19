// The website wallet's desktop dashboard, live on the Hegotá network in networks.json: create and onboard, pin the inspector, check the
// signing key against the account, pay, load onchain activity (token and EIP-7708 ETH transfers), restore from the 24
// words in a fresh browser (the wallet finds the onchain key, rotates to the next index, then pays), and keep the Daisugi
// archive readable.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { encodeFunctionData, parseAbi, parseEther, type Hex } from "viem";
import { read } from "./lib/hegota-live.ts";
import {
  RECIPIENT,
  SHOTS,
  USDC,
  WALLET,
  balanceOf,
  click,
  create,
  deployed,
  evidence,
  fundEth,
  go,
  addressOfPhrase,
  openedWallet,
  restoreWithPhrase,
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
  const { address, phrase } = await create(p);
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

  // Restore in a fresh browser from the 24 words. The account holds key 0; the wallet finds it, then rotates to key 1.
  const keyHash = async (): Promise<Hex> =>
    ("0x" + (await read<Hex>("eth_call", { to: address, data: encodeFunctionData({ abi: parseAbi(["function signer() view returns (address, bytes32)"]), functionName: "signer" }) }, "latest")).slice(66, 130)) as Hex;
  const before = await keyHash();
  const fresh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const q = await fresh.newPage();
  await q.goto(WALLET + "/app");
  const opened = restoreWithPhrase(q, phrase);
  await q.getByText("Securing your wallet").waitFor({ timeout: 600_000 });
  await shot(q, "w2-securing");
  assert.equal(await opened, address);
  const after = await keyHash();
  assert.notEqual(after, before, "restoring rotated the account's key");
  step("restored from the 24 words in a fresh browser: same account, moved to a fresh key", { keyHashBefore: before, keyHashAfter: after, shot: await shot(q, "w3-restored") });
  await go(q, "Send");
  await q.locator("#asset").getByRole("button", { name: "USDC", exact: true }).click();
  await q.locator("#send-to").fill(RECIPIENT);
  await q.locator("#send-amount").fill("0.5");
  await click(q, "Review payment");
  const restoredPay = await signAndSettle(q, address);
  step("paid 0.5 test USDC from the restored wallet", summary(restoredPay.receipt));

  // Add account: Account 2 is account' 1 of the same phrase, opened without another password, and a restore finds both.
  await click(q, /switch account/);
  await q.getByRole("menuitem", { name: /Add account/ }).click();
  const second = await addressOfPhrase(phrase, 1);
  assert.equal(await openedWallet(q), second);
  await deployed(second);
  await until("100 test USDC on Account 2", async () => (await balanceOf(USDC, second)) === 100_000_000n);
  assert.equal(new URL(q.url()).searchParams.get("account"), "2");
  step("Add account made Account 2 from the same phrase, deployed and funded with test USDC", { second, shot: await shot(q, "w4-account-2") });
  await fresh.close();

  const again = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const rp = await again.newPage();
  await rp.goto(WALLET + "/app");
  const first = restoreWithPhrase(rp, phrase);
  await rp.getByText("Securing your wallet").waitFor({ timeout: 600_000 });
  assert.equal(await first, address);
  await click(rp, /switch account/);
  await rp.getByRole("menuitem", { name: /Account 2/ }).click();
  await rp.getByText("Securing your wallet").waitFor({ timeout: 300_000 });
  assert.equal(await openedWallet(rp), second);
  step("restoring the phrase again found both accounts", { shot: await shot(rp, "w5-both-accounts") });
  await again.close();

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
