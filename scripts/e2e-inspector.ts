// Read-only integration smoke test. Load the built app locally and permit only
// public Daisugi lookups. No wallet, extension, backend, or signing keys.
import assert from "node:assert/strict";
import { chromium, type Page } from "playwright";

const origin = "https://localhost";
const cases = [
  {
    hash: "0xcefd2a1c29c3525673d273a89c10a237268e182062d0ef5c8a796cdc376a3050",
    gas: 341550,
    block: 180370,
    width: 375,
  },
  {
    hash: "0x50e49a2bf7cf6239019ae90f5f40836774add21ae95277d82fd09492b467ac16",
    gas: 332830,
    block: 180372,
    width: 1366,
  },
];
const allowed = new Set([
  "eth_chainId",
  "eth_getBlockByNumber",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
]);
const browser = await chromium.launch({ channel: "chromium" });
const errors: string[] = [];
async function fits(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert(overflow <= 1, `Page extends ${overflow}px past viewport`);
}
try {
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const calls: string[] = [];
  await ctx.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin && request.method() === "GET" && !url.pathname.startsWith("/api/")) {
      return route.fulfill({ path: "app/dist" + (url.pathname === "/inspect" ? "/index.html" : url.pathname) });
    }
    if (url.href === "https://daisugi.fyi/rpc") {
      if (request.method() === "OPTIONS") return route.continue();
      if (request.method() === "POST") {
        const body = request.postDataJSON();
        const requests = Array.isArray(body) ? body : [body];
        if (requests.length && requests.every((r) => allowed.has(r.method))) {
          calls.push(...requests.map((r) => r.method));
          return route.continue();
        }
      }
    }
    errors.push("Unexpected request " + request.method() + " " + url.origin + url.pathname);
    return route.abort();
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (err) => errors.push(err.message));
  await page.goto(origin + "/inspect");
  await page.getByRole("heading", { level: 1 }).first().waitFor();
  await page.getByRole("tab", { name: "Raw bytes" }).click();
  await page
    .locator("button")
    .filter({ hasText: /Hegotá\s*mixed/i })
    .click();
  await page.getByText("Matches 3 pinned hashes").first().waitFor();
  await page.getByLabel("Daisugi envelope").click();
  await page.getByRole("button", { name: "Decode as Daisugi" }).click();
  await page.getByRole("button", { name: "Decode as Hegotá" }).waitFor();
  await page.locator("#inspect-raw").fill("0x0200");
  await page.getByRole("button", { name: "Decode as Daisugi" }).click();
  await page.getByText(/Type byte is 0x02/).waitFor();
  assert.equal(calls.length, 0);
  console.log("PASS local vector, wrong envelope and invalid type, no requests");
  for (const { hash, block, gas, width } of cases) {
    calls.length = 0;
    await page.setViewportSize({ width, height: 880 });
    await page.goto(origin + "/inspect?tx=" + hash);
    await page.waitForFunction(
      ({ block, gas }) => {
        const text = document.body.innerText.replace(/[,\s]/g, "");
        return text.includes(String(block)) && text.includes(String(gas));
      },
      { block, gas },
      { timeout: 25000 },
    );
    assert(calls.includes("eth_getTransactionByHash") && calls.includes("eth_getTransactionReceipt"));
    await page
      .getByText(block === 180370 ? /Atomic batch rolled back/ : /appears to repay the sponsor/)
      .first()
      .waitFor();
    await fits(page);
    console.log("PASS Daisugi inspector", block, width);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
