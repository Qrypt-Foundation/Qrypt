// The gas-station path, live on the Hegotá network in networks.json through the real UI: the wallet is told to skip the
// sponsor's pay frame (the `qrypt.payment` device flag, as when the public mempool refuses that frame), so a fresh
// zero-ETH account asks /api/station for test ETH, then self-pays and repays the sponsor in test USDC. A second payment
// needs no new top-up. Then a mint, also through the station.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import type { Address } from "viem";
import {
  RECIPIENT,
  SHOTS,
  SPONSOR,
  TEUR,
  USDC,
  balanceOf,
  click,
  create,
  deployed,
  ethOf,
  evidence,
  forceStation,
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

async function pay(p: Page, address: Address, amount: string) {
  await go(p, "Send");
  await p.locator("#asset").getByRole("button", { name: "USDC", exact: true }).click();
  await p.locator("#send-to").fill(RECIPIENT);
  await p.locator("#send-amount").fill(amount);
  await click(p, "Review payment");
  await p.getByText(/Network fee [0-9.]+ test USDC/).waitFor();
  return signAndSettle(p, address);
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const errors = watch(context);
  await forceStation(context);
  page = await context.newPage();
  const p = page;
  const topUps: number[] = [];
  p.on("request", (r) => r.url().endsWith("/api/station") && r.method() === "POST" && topUps.push(Date.now()));

  const { address } = await create(p);
  await deployed(address);
  await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);
  assert.equal(await ethOf(address), 0n);
  step("onboarded with 100 test USDC and no ETH; the device flag sends fees through the gas station", { address });

  const sponsorBefore = await balanceOf(USDC, SPONSOR);
  let r = await pay(p, address, "1");
  assert.equal(topUps.length, 1, "one top-up request");
  assert.equal(r.attempt.via, "station");
  assert.equal(r.receipt.payer?.toLowerCase(), address.toLowerCase(), "the account paid its own gas");
  const repaid = (await balanceOf(USDC, SPONSOR)) - sponsorBefore;
  assert(repaid > 0n, "the sponsor was repaid in test USDC");
  const left = await ethOf(address);
  assert(left > 0n, "the top-up covered the fee with ETH to spare");
  step("first payment: topped up, self-paid, repaid in test USDC", { ...summary(r.receipt), repaid: Number(repaid) / 1e6, ethLeft: left.toString(), shot: await shot(p, "s1-station") });

  r = await pay(p, address, "0.5");
  assert.equal(topUps.length, 1, "no second top-up while the account holds enough test ETH");
  assert.equal(r.attempt.via, "station");
  step("second payment from the same top-up", summary(r.receipt));

  await go(p, "Portfolio");
  await click(p, "Get 100 test tEUR");
  await p.getByText("Review test tokens").waitFor();
  r = await signAndSettle(p, address);
  assert.equal(r.attempt.via, "station");
  assert.equal(await balanceOf(TEUR, address), 100_000_000n);
  step("minted 100 test tEUR through the station", summary(r.receipt));

  assert.deepEqual(errors, []);
  writeFileSync(join(SHOTS, "evidence-station.json"), JSON.stringify(evidence, null, 1));
  console.log("PASS live gas station; evidence in " + SHOTS);
} catch (e) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(SHOTS, "failure-station.png"), fullPage: true }).catch(() => undefined);
    console.error((await page.locator("body").innerText().catch(() => "")).slice(0, 1500));
  }
  writeFileSync(join(SHOTS, "evidence-station.json"), JSON.stringify(evidence, null, 1));
  throw e;
} finally {
  await browser.close();
}
