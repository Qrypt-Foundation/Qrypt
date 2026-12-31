// The Hegotá wallet on a phone viewport, live on the Hegotá network in networks.json: create and onboard, the five-tab bar with Swap, the page
// fits the screen, a pay link opens the wallet with the payment filled in and pays it with the fee in test USDC, and
// Receive builds a pay link that parses back to the same request.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, devices, type Page } from "playwright";
import { parsePaymentRequest } from "../app/src/lib/payment-request.ts";
import { network } from "../packages/protocol/src/networks.ts";
import {
  RECIPIENT,
  SHOTS,
  USDC,
  WALLET,
  assertPaid,
  balanceOf,
  click,
  create,
  faucetTakes,
  evidence,
  readPhrase,
  showPhrase,
  shot,
  signAndSettle,
  step,
  summary,
  until,
  watch,
} from "./lib/hegota-wallet-e2e.ts";

const fits = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const { defaultBrowserType: _webkit, ...iphone } = devices["iPhone 15"];
const browser = await chromium.launch({ channel: "chromium", headless: true });
let page: Page | undefined;
try {
  const context = await browser.newContext({ ...iphone, permissions: ["clipboard-read", "clipboard-write"] });
  const errors = watch(context);
  page = await context.newPage();
  const p = page;
  const { address, phrase } = await create(p);
  assert(await faucetTakes(address), "a new account has no code, so the public faucet takes its address");
  await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);
  await p.reload();
  await p.getByText("100.00").first().waitFor();
  const tabs = p.getByRole("navigation", { name: "Wallet", exact: true }).getByRole("button");
  assert.deepEqual(await tabs.allInnerTexts(), ["Home", "Send", "Swap", "Activity", "Settings"]);
  assert(await fits(p), "home overflows the phone screen");
  step("phone wallet onboarded; tab bar Home, Send, Swap, Activity, Settings; no horizontal overflow", {
    address,
    shot: await shot(p, "m1-home"),
  });

  // Receive: a pay link with an amount.
  await click(p, "Receive to this account");
  await p.locator("#request-amount").fill("0.25");
  await click(p, "Copy link");
  const link = await p.evaluate(() => navigator.clipboard.readText());
  assert.deepEqual(parsePaymentRequest(link), { to: address, amount: "0.25", asset: undefined, link: true, chain: network.chainId });
  step("Receive builds a pay link", { link, shot: await shot(p, "m2-receive") });
  await p.keyboard.press("Escape");

  // A pay link from someone else opens the wallet with the payment filled in.
  await p.goto(`${WALLET}/pay?to=${RECIPIENT}&amount=0.25`);
  await p.locator("#send-to").waitFor();
  assert.equal(await p.locator("#send-to").inputValue(), RECIPIENT);
  assert.equal(await p.locator("#send-amount").inputValue(), "0.25");
  assert.equal(await p.locator("#asset").getByRole("button", { name: "USDC", exact: true }).getAttribute("aria-pressed"), "true");
  assert(await fits(p), "send overflows the phone screen");
  step("a pay link prefilled recipient, amount and USDC", { shot: await shot(p, "m3-pay-link") });
  await click(p, "Review payment");
  await p.getByText(/Network fee [0-9.]+ test USDC/).waitFor();
  const r = await signAndSettle(p, address);
  assertPaid(r, address, "station");
  step("paid the pay link, fee in test USDC from a zero-ETH account", { ...summary(r.receipt), fee: r.attempt.fee });

  await p.getByRole("navigation", { name: "Wallet", exact: true }).getByRole("button", { name: "Settings", exact: true }).click();
  await p.getByText("Rotate key").first().waitFor();
  await p.getByText("Recovery phrase").first().waitFor();
  assert.equal(await p.getByText(/encrypted backup|Download backup/i).count(), 0, "no backup file anywhere in settings");
  assert(await fits(p), "settings overflows the phone screen");
  step("settings lists the recovery phrase, key rotation and under the hood", { shot: await shot(p, "m4-settings") });

  // The phrase screen and the replace flow fit the phone, and the words read back as the ones the wallet was created with.
  await p.getByRole("button", { name: /Recovery phrase/ }).click();
  assert.equal(await showPhrase(p), phrase);
  assert(await fits(p), "the recovery phrase overflows the phone screen");
  await click(p, "Replace recovery phrase");
  await readPhrase(p);
  assert(await fits(p), "the new phrase overflows the phone screen");
  step("the recovery phrase and the replace screen fit the phone", { shot: await shot(p, "m5-phrase") });
  assert.deepEqual(errors, []);
  writeFileSync(join(SHOTS, "evidence-mobile.json"), JSON.stringify(evidence, null, 1));
  console.log("PASS live phone wallet; evidence in " + SHOTS);
} catch (e) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(SHOTS, "failure-mobile.png"), fullPage: true }).catch(() => undefined);
    console.error((await page.locator("body").innerText().catch(() => "")).slice(0, 1500));
  }
  throw e;
} finally {
  await browser.close();
}
