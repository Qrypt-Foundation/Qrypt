// Read-only integration smoke test. Load the built app locally, permit only public Daisugi lookups and answer the
// Hegotá ones here, as a devnet-1 node does. No wallet, extension, backend, or signing keys.
import assert from "node:assert/strict";
import { keccak256, toHex, type Hex } from "viem";
import hashVectors from "./fixtures/eip-8141-19ca3abf/transaction-hash-vectors.json";
import eels from "./fixtures/hegota-devnet1-eels.json";
import { decodeHegota, hegotaHashes } from "../packages/protocol/src/hegota.ts";
import { hegota } from "../packages/protocol/src/hegota-network.ts";
import { chromium, type Page } from "playwright";

// ---- A Hegotá node with one transaction, named by whatever hash a case asks for ----
const sent = { ...decodeHegota(eels.vectors.find((v) => v.name === "atomic-batch")!.rawTransaction as Hex), chainId: hegota.chainId };
const { txHash, fullHash: payloadHash } = hegotaHashes(sent);
const otherHash = keccak256("0x1234");
const node = { name: txHash, answersTo: [txHash], statuses: ["0x1", "0x1", "0x1", "0x0"] };
const q = (n: bigint | number) => toHex(n);
const at = { blockHash: keccak256("0x01"), blockNumber: "0x12d687" };
function hegotaNode(method: string, [param]: unknown[]) {
  if (method === "eth_chainId") return q(hegota.chainId);
  if (method === "eth_getBlockByNumber")
    return param === "0x0" ? { hash: hegota.genesis, number: "0x0", timestamp: "0x0" } : { hash: at.blockHash, number: at.blockNumber, timestamp: "0x6b2ae250", baseFeePerGas: "0x7" };
  if (!node.answersTo.includes(param as Hex)) return null;
  if (method === "eth_getTransactionByHash")
    return {
      type: "0x6",
      hash: node.name,
      chainId: q(sent.chainId),
      nonce: q(sent.nonce),
      from: sent.sender,
      maxFee: q(sent.maxFee),
      maxPriorityFeePerGas: q(sent.priorityFee),
      frames: sent.frames.map((f) => ({ mode: q(f.mode), flags: q(f.flags), ...(f.target && { target: f.target }), executionGas: q(f.execution), stateGas: q(f.state), value: q(f.value), data: f.data })),
      ...at,
    };
  return {
    transactionHash: node.name,
    ...at,
    status: "0x1",
    gasUsed: q(531_472),
    effectiveGasPrice: "0x3dd6b9d5",
    payer: sent.sender,
    logs: [],
    frameReceipts: node.statuses.map((s) => ({ status: s, gasUsed: "0x5208", executionGasUsed: "0x5208", stateGasUsed: "0x0", logs: [] })),
  };
}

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
    if (url.origin === origin && url.pathname === "/api/hegota" && request.method() === "POST") {
      const { id, method, params } = request.postDataJSON();
      assert(allowed.has(method), method);
      return route.fulfill({ json: { jsonrpc: "2.0", id, result: hegotaNode(method, params) } });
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
  await page.getByRole("button", { name: /Hegotá Sponsored USDC payment/ }).click();
  await page.getByText("Matches 3 pinned hashes").first().waitFor();
  await page.getByText("Not for the public mempool").waitFor();
  await page.locator("#inspect-raw").fill(hashVectors.find((v) => v.name === "elided-flag-set")!.rawTransaction!);
  await page.getByRole("button", { name: "Decode as Hegotá" }).click();
  await page.getByText(/this is a signing preimage, not a transaction/).waitFor();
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

  const find = async (hash: Hex, names: Hex, text: string | RegExp) => {
    Object.assign(node, { name: names, answersTo: [names, hash] });
    await page.goto(`${origin}/inspect?network=hegota&tx=${hash}`);
    await page.getByText(text).first().waitFor();
    await fits(page);
  };
  await find(txHash, txHash, "Atomic batch rolled back: frames 2, 3");
  await page.getByText(/^Frame 3 reverted\. Frame 2 reports success/).waitFor();
  await page.getByText(txHash, { exact: true }).first().waitFor();
  assert.equal(await page.getByText(/This node names the transaction/).count(), 0);
  await find(payloadHash, payloadHash, "This node names the transaction by its payload hash");
  await find(payloadHash, txHash, "Atomic batch rolled back: frames 2, 3");
  await find(otherHash, otherHash, "This node names the transaction by another hash");
  await find(otherHash, txHash, "Node returned a different transaction than requested.");
  node.statuses = ["0x1", "0x1", "0x0", "0x2"];
  await find(txHash, txHash, "Skipped");
  Object.assign(node, { answersTo: [] });
  await page.goto(`${origin}/inspect?network=hegota&tx=${payloadHash}`);
  await page.getByText(/Hegotá names a transaction by its signature hash/).waitFor();
  console.log("PASS Hegotá lookup by hash, a skipped frame, and nodes that use another hash");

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
