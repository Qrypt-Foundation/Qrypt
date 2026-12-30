// The signer worker failing on a phone right after the Face ID sheet left wallet creation stuck until "Hegotá signer
// timed out." This creates a wallet with Face ID (virtual authenticator) while the worker never starts, once with its
// script held open (a silent stall) and once with it refused (an error), and expects the wallet to appear anyway.
// Then it pays from the second wallet, so signing takes the same path. Phone viewport.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180, or QRYPT_WALLET=<site>.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, devices, type Page } from "playwright";
import type { Address } from "viem";
import { RECIPIENT, SHOTS, USDC, balanceOf, click, create, faucetTakes, evidence, faceId, go, shot, signAndSettle, step, summary, until, watch } from "./lib/hegota-wallet-e2e.ts";

const { defaultBrowserType: _ignored, ...iphone } = devices["iPhone 15"];
const browser = await chromium.launch({ channel: "chromium", headless: true });

async function withoutWorker(mode: "stall" | "refuse") {
  const context = await browser.newContext({ ...iphone, serviceWorkers: "block" });
  const errors = watch(context);
  let held = 0;
  await context.route(/signer\.worker/, (route) => {
    held++;
    if (mode === "refuse") return route.abort();
    // "stall": never answer, so the worker never runs and never errors.
  });
  const page = await context.newPage();
  const fallbacks: string[] = [];
  page.on("console", (m) => m.text().includes("signing on the main thread") && fallbacks.push(m.text()));
  await faceId(page);
  const started = Date.now();
  const { address } = await create(page, { passkey: true });
  const ms = Date.now() - started;
  assert(held > 0, "the signer worker script was requested");
  assert(fallbacks.length > 0, "the wallet fell back to signing on the main thread");
  assert(!(await page.getByText("signer timed out").count()), "no timeout error");
  step(`Face ID create with the worker ${mode === "stall" ? "stalled" : "refused"}: wallet shown`, {
    address,
    ms,
    workerRequests: held,
    shot: await shot(page, `f-${mode}`),
  });
  assert.deepEqual(errors, []);
  return { page, address };
}

async function pay(page: Page, address: Address) {
  assert(await faucetTakes(address), "a new account has no code, so the public faucet takes its address");
  await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);
  await page.getByText("100.00").first().waitFor({ timeout: 60_000 });
  await go(page, "Send");
  await page.locator("#asset").getByRole("button", { name: "USDC", exact: true }).click();
  await page.locator("#send-to").fill(RECIPIENT);
  await page.locator("#send-amount").fill("0.1");
  await click(page, "Review payment");
  await page
    .getByText(/Network fee [0-9.]+ test USDC|Maximum network fee/)
    .waitFor()
    .catch(async (e) => {
      const alert = await page.getByRole("alert").allInnerTexts().catch(() => []);
      throw Error(`no payment review (${alert.join(" | ") || "no alert"}); see ${await shot(page, "f-review-missing")}`, { cause: e });
    });
  const { receipt } = await signAndSettle(page, address);
  step("paid 0.1 test USDC with the worker still refused", { ...summary(receipt), shot: await shot(page, "f-paid") });
}

try {
  if (process.env.QRYPT_ONLY !== "pay") {
    const stalled = await withoutWorker("stall");
    await stalled.page.context().close();
  }
  const refused = await withoutWorker("refuse");
  await pay(refused.page, refused.address as Address);
  writeFileSync(join(SHOTS, "signer-fallback.json"), JSON.stringify(evidence, null, 1));
  console.log("PASS signer fallback; evidence in " + SHOTS);
} finally {
  await browser.close();
}
