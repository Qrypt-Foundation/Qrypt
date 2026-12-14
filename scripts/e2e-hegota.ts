// Offline wallet exercise. Browser requests never reach the public network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Page, type BrowserContext } from "playwright";
import { slice, toHex, type Hex } from "viem";
import { hegota } from "../packages/protocol/src/hegota-network.ts";
import { decodeHegota, hegotaHashes } from "../packages/protocol/src/hegota.ts";
import { verifyHegota } from "../packages/lean/hegota/protocol.ts";
import { identity } from "../packages/protocol/src/hegota-account/index.ts";
import { allowed } from "../app/api/hegota.ts";
const site = "https://localhost";
const recipient = "0x4444444444444444444444444444444444444444";
let nonce = 0n,
  runtime = "0x",
  wrong = false,
  stale = false,
  sent = 0;
const receipts = new Map<string, unknown>();
const deployerCode =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
const errors: string[] = [];
async function intercept(context: BrowserContext) {
  context.setDefaultTimeout(35000);
  context.on("page", (page) => page.on("pageerror", (e) => errors.push(e.message)));
  await context.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.protocol === "chrome-extension:") return route.continue();
    if (url.href === site + "/api/hegota" || url.origin === hegota.rpc) {
      if (req.method() === "OPTIONS")
        return route.fulfill({
          headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" },
        });
      const { method, params, id } = req.postDataJSON();
      try {
        assert(allowed(method, params), method);
        let result: unknown;
        switch (method) {
          case "eth_chainId":
            result = toHex(hegota.chainId);
            break;
          case "eth_getBlockByNumber":
            result = {
              hash: wrong ? toHex(1, { size: 32 }) : hegota.genesis,
              number: "0x42",
              timestamp: toHex(stale ? 1 : Math.floor(Date.now() / 1000)),
              baseFeePerGas: "0x7",
            };
            break;
          case "eth_getBalance":
            result = toHex(10n ** 18n);
            break;
          case "eth_getCode":
            result = params[0].toLowerCase() === hegota.deployer ? deployerCode : runtime;
            break;
          case "eth_getTransactionCount":
            result = toHex(nonce);
            break;
          case "eth_getTransactionReceipt":
            result = receipts.get(params[0]) ?? null;
            break;
          case "eth_sendRawTransaction": {
            const tx = decodeHegota(params[0] as Hex);
            assert.equal(tx.chainId, hegota.chainId);
            assert.equal(tx.nonce, nonce);
            assert.deepEqual(verifyHegota(tx), [true]);
            const a = identity(slice(tx.frames[0].data, 64, 100));
            assert.equal(a.address.toLowerCase(), tx.sender.toLowerCase());
            assert.equal(tx.frames.at(-1)?.target, recipient);
            assert.equal(tx.frames.at(-1)?.value, 10n ** 16n);
            assert.equal(tx.frames.length, sent ? 3 : 4);
            runtime = a.runtime;
            nonce += sent ? 1n : 2n;
            sent++;
            const hash = hegotaHashes(tx).txHash;
            receipts.set(hash, {
              transactionHash: hash,
              status: "0x1",
              blockHash: hegota.genesis,
              blockNumber: "0x42",
              frameReceipts: tx.frames.map(() => ({ status: "0x1" })),
            });
            result = hash;
            break;
          }
          default:
            throw Error(method);
        }
        return route.fulfill({ json: { jsonrpc: "2.0", result, id }, headers: { "access-control-allow-origin": "*" } });
      } catch (e) {
        errors.push(String(e));
        return route.abort();
      }
    }
    if (url.origin === site && !url.pathname.startsWith("/api/"))
      return route.fulfill({ path: "app/dist" + (["/app", "/connect", "/dapp", "/pay"].includes(url.pathname) ? "/app.html" : url.pathname) });
    errors.push(url.origin + url.pathname);
    return route.abort();
  });
}
const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const click = (p: Page, name: string) => button(p, name).click();
const password = "local-device-password";
const filePassword = "local-backup-password";
async function protect(p: Page, action: string) {
  const root = action === "Restore" ? p.getByRole("dialog") : p.locator("main");
  await root
    .locator("#vault-password")
    .or(root.locator("button:enabled").filter({ hasText: action + " with Face ID" }))
    .first()
    .waitFor();
  if (await root.getByText("Use a password instead").isVisible())
    await root.getByText("Use a password instead").click();
  await root.locator("#vault-password").fill(password);
  await root.locator("#vault-confirm").fill(password);
  await click(p, action + " with a password");
}
async function backup(p: Page) {
  await p.getByLabel("Backup password").fill(filePassword);
  const download = p.waitForEvent("download");
  await click(p, "Download backup");
  const file = {
    name: "backup.json",
    mimeType: "application/json",
    buffer: readFileSync(await (await download).path()),
  };
  await p.getByLabel("Reopen backup file").setInputFiles(file);
  await click(p, "Verify backup");
  return file;
}
async function restore(p: Page, file: Awaited<ReturnType<typeof backup>>) {
  await click(p, "Restore from a backup");
  await p.locator("#restore-file").setInputFiles(file);
  await p.locator("#restore-password").fill(filePassword);
  await click(p, "Continue");
  await protect(p, "Restore");
}
async function fits(p: Page) {
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "wallet overflows viewport");
}
async function mobileTab(p: Page, name: string) {
  await p.getByRole("navigation", { name: "Wallet", exact: true }).getByRole("button", { name, exact: true }).click();
}
async function pay(p: Page) {
  await mobileTab(p, "Send");
  await p.getByLabel("Recipient").fill(recipient);
  await p.getByLabel("Amount in test ETH").fill("0.01");
  await click(p, "Review payment");
  await click(p, "Sign and send");
  await p.getByText("Payment included").first().waitFor();
}
assert(!allowed("eth_sendRawTransaction", ["0x02"]));
assert(!allowed("eth_getBlockByNumber", ["latest", true]));
assert(!allowed("eth_call", [{}]));
const browser = await chromium.launch();
let p: Page | undefined;
try {
  const c = await browser.newContext({ serviceWorkers: "block", viewport: { width: 375, height: 812 } });
  await intercept(c);
  p = await c.newPage();
  await p.goto(site + "/app");
  await protect(p, "Create");
  const address = await button(p, "Copy address").innerText();
  assert.equal(await button(p, "Swap").count(), 0);
  await fits(p);
  await click(p, "Verify a backup before funding");
  const file = await backup(p);
  await p.getByText("Open Hegotá devnet-0 faucet").waitFor();
  await mobileTab(p, "Home");
  wrong = true;
  await click(p, "Refresh balance");
  await p.getByText(/Wrong network/).waitFor();
  wrong = false;
  stale = true;
  await click(p, "Refresh balance");
  await p.getByText(/head is stale/).waitFor();
  stale = false;
  await click(p, "Refresh balance");
  await p.getByText(/head is stale/).waitFor({ state: "hidden" });
  await pay(p);
  assert.equal(sent, 1);
  await p.goto(site + "/app?profile=daisugi");
  await p.getByText("Daisugi archive", { exact: true }).waitFor();
  assert.equal(await p.locator("#vault-password").count(), 0);
  await p.goto(site + "/app");
  await button(p, "Copy wallet address").waitFor();
  await p.setViewportSize({ width: 1366, height: 900 });
  await button(p, "Portfolio").waitFor();
  await fits(p);
  assert.equal(await button(p, "Copy wallet address").getAttribute("title"), address);
  await p.goto(site + "/pay?to=" + recipient);
  await p.getByText(/This link is for a retired network/).waitFor();
  await p.goto(site + "/dapp");
  const opened = p.waitForEvent("popup");
  await click(p, "Connect");
  const approval = await opened;
  await click(approval, "Connect");
  await p.getByText("Hegotá test ETH · 1").waitFor();
  assert.equal(sent, 1);
  await c.close();
  const dist = resolve("extension/dist");
  const ext = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    args: ["--host-resolver-rules=MAP * ~NOTFOUND", "--disable-extensions-except=" + dist, "--load-extension=" + dist],
  });
  try {
    await intercept(ext);
    const sw = ext.serviceWorkers()[0] ?? (await ext.waitForEvent("serviceworker"));
    const base = "chrome-extension://" + new URL(sw.url()).host;
    p = await ext.newPage();
    await p.goto(base + "/wallet.html");
    await restore(p, file);
    assert.equal(await button(p, "Copy wallet address").getAttribute("title"), address);
    await p.setViewportSize({ width: 360, height: 600 });
    await button(p, "Home").waitFor();
    await fits(p);
    await pay(p);
    assert.equal(sent, 2);
    const popup = await ext.newPage();
    await popup.setViewportSize({ width: 360, height: 600 });
    await popup.goto(base + "/popup.html");
    await popup.locator("#unlock-password").fill(password);
    await click(popup, "Unlock with password");
    await button(popup, "Copy wallet address").waitFor();
    await fits(popup);
  } finally {
    await ext.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS Hegotá web creation, funding gate, archive separation, retired links, dapp consent, wrong genesis, stale head, first spend, extension restore, repeat payment, popup",
  );
} catch (e) {
  console.error(errors, p && !p.isClosed() ? await p.locator("body").innerText() : "");
  throw e;
} finally {
  await browser.close();
}
