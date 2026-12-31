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
  TEUR,
  USDC,
  assertPaid,
  balanceOf,
  click,
  create,
  faucetTakes,
  ethOf,
  evidence,
  go,
  shot,
  signAndSettle,
  step,
  summary,
  until,
  watch,
  repaidIn,
} from "./lib/hegota-wallet-e2e.ts";

const browser = await chromium.launch({ channel: "chromium", headless: true });
let page: Page | undefined;

/**
 * Signs what is under review and checks who paid. The account's own test ETH goes first, so the station is asked only when
 * that falls short, and a payment the account covers repays nothing.
 */
async function paid(p: Page, address: Address) {
  const own = await ethOf(address);
  const line = await p.getByText(/network fee [0-9.]+ test (USDC|ETH)/i).first().innerText();
  const via = /network fee [0-9.]+ test USDC/i.test(line) ? "station" : "self";
  const r = await signAndSettle(p, address);
  assertPaid(r, address, via);
  const repaid = await repaidIn(r.receipt);
  if (via === "station") assert(repaid > 0n, "the sponsor was repaid in test USDC");
  else {
    assert.equal(repaid, 0n, "its own test ETH paid, so there is no repay");
    assert(own > 0n, "a top-up had left test ETH in the account");
  }
  return { ...r, via, repaid };
}
async function pay(p: Page, address: Address, amount: string) {
  await go(p, "Send");
  await p.locator("#asset").getByRole("button", { name: "USDC", exact: true }).click();
  await p.locator("#send-to").fill(RECIPIENT);
  await p.locator("#send-amount").fill(amount);
  await click(p, "Review payment");
  await p.getByText(/network fee [0-9.]+ test/i).first().waitFor();
  return paid(p, address);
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
  assert(await faucetTakes(address), "a new account has no code, so the public faucet takes its address");
  await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);
  await p.getByText("100.00").first().waitFor(); // the page reads the chain once a block
  assert.equal(await ethOf(address), 0n);
  step("onboarded with 100 test USDC and no ETH", { address });

  let r = await pay(p, address, "1");
  assert.equal(r.via, "station", "an account without test ETH pays through the station");
  assert.equal(new Set([...asked, ...sent]).size, 1, "one signed transaction, for the station and for the network");
  const { repaid } = r;
  const left = await ethOf(address);
  assert(left > 0n, "the top-up covered the fee with ETH to spare");
  step("first payment: topped up, self-paid, repaid in test USDC", { ...summary(r.receipt), repaid: Number(repaid) / 1e6, ethLeft: left.toString(), shot: await shot(p, "s1-station") });

  r = await pay(p, address, "0.5");
  assert(r.repaid < repaid, "the leftover test ETH went first, so the second repay is smaller, or none");
  step("second payment: the leftover test ETH first, the station for the rest", { ...summary(r.receipt), via: r.via, repaid: Number(r.repaid) / 1e6 });

  await go(p, "Portfolio");
  await click(p, "Get 100 test tEUR");
  await p.getByText("Review test tokens").waitFor();
  r = await paid(p, address);
  assert.equal(await balanceOf(TEUR, address), 100_000_000n);
  step("minted 100 test tEUR", { ...summary(r.receipt), via: r.via });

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
