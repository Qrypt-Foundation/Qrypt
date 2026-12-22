// The gas station, live on the Hegotá network in networks.json through the real UI: a fresh zero-ETH account signs a payment
// once, /api/station funds exactly what that transaction lacks, and the account submits the same bytes and repays the
// sponsor in test USDC. The next payment uses the test ETH left over first, so its top-up and its repay are smaller. Then a
// mint. SPONSOR_MODE has to be `station`, the default.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import type { Address, Hex } from "viem";
import {
  RECIPIENT,
  SHOTS,
  SPONSOR,
  TEUR,
  USDC,
  assertPaid,
  balanceOf,
  click,
  create,
  deployed,
  ethOf,
  evidence,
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
  page = await context.newPage();
  const p = page;
  const asked: Hex[] = [];
  const sent: Hex[] = [];
  p.on("request", (r) => {
    if (r.method() !== "POST") return;
    if (r.url().endsWith("/api/station")) asked.push(r.postDataJSON().tx);
    if (r.url().endsWith("/api/hegota") && r.postDataJSON().method === "eth_sendRawTransaction") sent.push(r.postDataJSON().params[0]);
  });

  const { address } = await create(p);
  await deployed(address);
  await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);
  assert.equal(await ethOf(address), 0n);
  step("onboarded with 100 test USDC and no ETH", { address });

  const sponsorBefore = await balanceOf(USDC, SPONSOR);
  let r = await pay(p, address, "1");
  assertPaid(r, address, "station");
  assert.equal(new Set([...asked, ...sent]).size, 1, "one signed transaction, for the station and for the network");
  const repaid = (await balanceOf(USDC, SPONSOR)) - sponsorBefore;
  assert(repaid > 0n, "the sponsor was repaid in test USDC");
  const left = await ethOf(address);
  assert(left > 0n, "the top-up covered the fee with ETH to spare");
  step("first payment: topped up, self-paid, repaid in test USDC", { ...summary(r.receipt), repaid: Number(repaid) / 1e6, ethLeft: left.toString(), shot: await shot(p, "s1-station") });

  const between = await balanceOf(USDC, SPONSOR);
  r = await pay(p, address, "0.5");
  assertPaid(r, address, "station");
  const second = (await balanceOf(USDC, SPONSOR)) - between;
  assert(second > 0n && second < repaid, "the leftover test ETH went first, so the second repay is smaller");
  step("second payment: the leftover test ETH first, the station for the rest", { ...summary(r.receipt), repaid: Number(second) / 1e6 });

  await go(p, "Portfolio");
  await click(p, "Get 100 test tEUR");
  await p.getByText("Review test tokens").waitFor();
  r = await signAndSettle(p, address);
  assertPaid(r, address, "station");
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
