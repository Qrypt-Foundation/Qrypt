// Read-only integration smoke test. Load the built app locally and permit only
// public Daisugi lookups. No wallet, extension, backend, or signing keys.
import {POST} from "../app/api/hegota.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vectors from "../app/src/lib/inspect/vectors.json";
import { chromium, type Page } from "playwright";

// Keep the browser demo tied to the transaction that actually ran in the reference VM.
const fixtures = JSON.parse(readFileSync("spikes/hegota-client/fixtures/cases.json", "utf8"));
const signed = fixtures.cases.find((c: { name: string }) => c.name === "qrypt-signed-payment");
const demo = vectors.find((v) => v.id === "hegota-qrypt");
assert(demo && signed);
assert.equal(demo.raw, signed.raws[0]);
assert.equal(demo.expected.txHash, signed.qrypt[0].txHash);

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
      return route.fulfill({ path: "app/dist" + (url.pathname === "/inspect" ? "/app.html" : url.pathname) });
    }
    if (url.href === origin+"/api/hegota"&&request.method()==="POST"&&allowed.has(request.postDataJSON().method)){
      calls.push(request.postDataJSON().method)
      const reply=await POST(new Request(url,{method:"POST",headers:{"content-type":"application/json"},body:request.postData()}))
      return route.fulfill({status:reply.status,contentType:"application/json",body:await reply.text()})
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
  await page.getByRole("button", { name: /Hegotá Qrypt payment/ }).click();
  await page.getByText("Matches 3 pinned hashes").first().waitFor();
  await page.setViewportSize({ width: 375, height: 840 });
  await page.getByRole("tab", { name: "Key upgrade" }).click();
  await page.getByText("Nonce 2", { exact: true }).waitFor();
  await page.getByRole("button", { name: "3. Bad proof" }).click();
  await page.getByText("Key change refused").waitFor();
  await page.getByText("leanSPHINCS active").waitFor();
  await page.getByRole("button", { name: "4. Switch key" }).click();
  await page.getByText("Falcon-512 active").waitFor();
  await page.getByText("Nonce 5", { exact: true }).waitFor();
  await fits(page);
  await page.getByRole("button", { name: "5. Pay with Falcon" }).click();
  await page.getByText("Nonce 6", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Inspect this step" }).click();
  await page
    .getByText(/Upgrade replay · Pay with Falcon/)
    .first()
    .waitFor();
  assert.equal(calls.length, 0);
  console.log("PASS local vectors, wrong envelope, invalid type, key upgrade and Falcon payment, no requests");
  await page.goto(origin+"/inspect?network=hegota&tx=0x4188cdb635b23552cb5921013a273adb0d5c7f061dcebe49e310e491f3a3e7a8")
  await page.getByText(/Hegotá block 3,?000/).first().waitFor({timeout:25000})
  await fits(page)
  console.log("PASS native Hegotá payment and two-dimensional receipt")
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
    assert.equal(calls.length,0,"Daisugi examples must work without an RPC");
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
