// All requests are intercepted, including worker fetches. No network or operator.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Page, type BrowserContext } from "playwright";
import { recoveryMessage, type RecoveryRecord } from "../app/src/lib/recovery-format.ts";
import {
  hashMessage,
  encodeAbiParameters,
  keccak256,
  pad,
  decodeFunctionData,
  hexToBytes,
  parseAbi,
  slice,
  toHex,
  type Hex,
} from "viem";
import { erc20Transfer, decodeTx, txHash, sigHash, CREATE2_DEPLOYER, Mode } from "@qpay/frametx";
import { verify } from "../packages/lean/leansphincs.ts";
import { appDigest, identity, chainId, genesis, verifier } from "../app/src/lib/lean/account.ts";
import history from "../spikes/first-payment/nethermind/historical.json";

import deployment from "../deployments/701563864.json";
let dollars = 5_000_000n;
const deployer =
  "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
const recipient = "0x4523452345234523452345234523452345234523";
const site = "https://localhost";
// Same WebAuthn relying party, independent origin storage. Both sites are intercepted.
const recoverySite = "https://localhost:8443";
const browser = await chromium.launch({ channel: "chromium" });
let nonce = 0n,
  funds = 0n,
  runtime: Hex = "0x",
  pk: Hex = "0x",
  wrongChain = false;
let delayReceipt = false,
  failExecution = false;
let receipt:
  | {
      transactionHash: Hex;
      payer: string;
      status: string;
      blockNumber: string;
      blockHash: string;
      logs?: unknown[];
      frameReceipts: { status: string }[];
    }
  | undefined;
const failures: unknown[] = [];
function valid(hash: Hex, sig: Hex) {
  assert.equal(verify(hexToBytes(pk), hexToBytes(hash), hexToBytes(sig)), true);
}
function rpc(method: string, params: Hex[]) {
  const [arg] = params;
  switch (method) {
    case "eth_chainId":
      return wrongChain ? "0x1" : toHex(chainId);
    case "eth_getBlockByNumber":
      return { hash: genesis, timestamp: toHex(Math.floor(Date.now() / 1000)), number: "0x10", baseFeePerGas: "0x7" };
    case "eth_getBalance":
      return toHex(funds);
    case "eth_getTransactionCount":
      return toHex(nonce);
    case "eth_getCode":
      if (arg.toLowerCase() === CREATE2_DEPLOYER.toLowerCase()) return deployer;
      if (arg.toLowerCase() === verifier) return history.contracts[verifier as keyof typeof history.contracts];
      return runtime;
    case "eth_sendRawTransaction": {
      const tx = decodeTx(arg);
      assert.equal(tx.chainId, chainId);
      assert.equal(tx.nonce, nonce);
      assert.equal(tx.frames.length, nonce ? 2 : 3);
      if (!nonce) {
        const create = tx.frames[0];
        pk = slice(create.data, (create.data.length - 2) / 2 - 32);
        const id = identity(pk);
        assert.equal(id.address.toLowerCase(), tx.sender.toLowerCase());
        assert.equal(create.data, toHex(0, { size: 32 }) + id.init.slice(2));
        runtime = id.runtime;
      }
      valid(sigHash(tx), tx.signatures[0].signature);
      const action = tx.frames.at(-1)!;
      assert.equal(tx.frames.at(-2)!.mode, Mode.VERIFY);
      assert.equal(action.mode, Mode.SENDER);
      const logs: unknown[] = [];
      if (action.target?.toLowerCase() === deployment.usdc.toLowerCase()) {
        assert.equal(action.value, 0n);
        assert.equal(action.data, erc20Transfer(recipient, 1250000n));
        dollars -= 1250000n;
        logs.push({
          address: action.target,
          topics: [
            keccak256(toHex("Transfer(address,address,uint256)")),
            pad(tx.sender.toLowerCase() as Hex),
            pad(recipient),
          ],
          data: toHex(1250000n, { size: 32 }),
        });
      } else if (action.data === "0x") {
        assert.equal(action.target, recipient);
        assert.equal(action.value, 10n ** 16n);
      } else {
        assert.equal(action.target?.toLowerCase(), tx.sender.toLowerCase());
        assert.equal(slice(action.data, 0, 4), "0xf605d759");
        const next = slice(action.data, 4);
        assert.notEqual(next, pk);
        pk = next;
      }
      assert(funds >= action.value + tx.fees.maxFee);
      funds -= (failExecution ? 0n : action.value) + tx.fees.maxFee;
      nonce = nonce ? nonce + 1n : 2n;
      receipt = {
        transactionHash: txHash(tx),
        logs: omitLog ? [] : logs,
        payer: tx.sender,
        status: "0x1",
        blockNumber: "0x10",
        blockHash: genesis,
        frameReceipts: tx.frames.map((_, i) => ({
          status: failExecution && i === tx.frames.length - 1 ? "0x0" : "0x1",
        })),
      };
      return receipt.transactionHash;
    }
    case "eth_getLogs":
      return (receipt?.logs ?? []).map((log) => ({
        ...(log as object),
        transactionHash: receipt?.transactionHash,
        blockNumber: "0x10",
        logIndex: "0x0",
      }));
    case "eth_getTransactionReceipt":
      assert.equal(arg, receipt?.transactionHash);
      return delayReceipt ? null : receipt;
    case "eth_call": {
      const { data, to } = arg as unknown as { data: Hex; to: Hex };
      if (data === "0x63ffab31") {
        assert(nonce > 0n);
        assert.equal(params[1], "0x10");
        return pk;
      }
      if (to.toLowerCase() === deployment.uniswap.quoter.toLowerCase())
        return encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [2000000n, 100000n]);
      if (to.toLowerCase() === deployment.uniswap.stateView.toLowerCase())
        return encodeAbiParameters(
          [{ type: "uint160" }, { type: "int24" }, { type: "uint24" }, { type: "uint24" }],
          [2n ** 96n, 0, 0, 3000],
        );
      if (data.startsWith("0x70a08231"))
        return toHex(to.toLowerCase() === deployment.usdc.toLowerCase() ? dollars : 0n, { size: 32 });
      const { args } = decodeFunctionData({
        abi: parseAbi(["function isValidSignature(bytes32,bytes) returns (bytes4)"]),
        data,
      });
      valid(appDigest(to, args[0]), args[1]);
      return "0x1626ba7e" + "00".repeat(28);
    }
    default:
      throw Error(method);
  }
}
let recovery: { id: Hex; record: RecoveryRecord } | undefined;
let saving = false;
let denySponsor = false,
  omitLog = false;
async function intercept(context: BrowserContext) {
  await context.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    try {
      if (url.protocol === "chrome-extension:") return await route.continue();
      if (url.href === "https://daisugi.fyi/rpc") {
        const headers = {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "content-type",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
        };
        if (req.method() === "OPTIONS") return await route.fulfill({ headers, status: 204 });
        const body = req.postDataJSON();

        const { method, params = [], id } = body;
        return await route.fulfill({ headers, json: { id, jsonrpc: "2.0", result: rpc(method, params) } });
      }
      if ((url.origin === site || url.origin === recoverySite) && !url.pathname.startsWith("/api/")) {
        return await route.fulfill({
          path: "app/dist" + (["/app", "/connect"].includes(url.pathname) ? "/app.html" : url.pathname),
        });
      }
      if (denySponsor && url.origin === site && url.pathname === "/api/sponsor") {
        const tx = decodeTx(req.postDataJSON().tx);
        valid(sigHash(tx), tx.signatures[0].signature);
        assert.equal(tx.signatures.length, 2);
        return await route.fulfill({ status: 422, json: { error: "Sponsor denied test payment" } });
      }
      if (saving && (url.origin === site || url.origin === recoverySite) && url.pathname === "/api/recovery") {
        if (req.method() === "PUT") {
          const { id, record, ts, signature } = req.postDataJSON();
          valid(appDigest(record.account, hashMessage(recoveryMessage(id, record, ts))), signature);
          recovery = { id, record };
          return await route.fulfill({ json: { ok: true } });
        }
        assert(recovery && recovery.id === url.searchParams.get("id"));
        return await route.fulfill({ json: recovery });
      }
      if (url.pathname.startsWith("/api/")) throw Error(url.pathname);
      return await route.abort();
    } catch (e) {
      failures.push(e);
      console.error(e);
      await route.abort();
    }
  });
}
async function open(path: string) {
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  await intercept(context);
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (e) => {
    console.error(e);
    failures.push(e);
  });
  await page.goto(site + path);
  return page;
}
const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const click = (p: Page, name: string) => button(p, name).click();
/** The balance card shows the account in short form whether or not it is activated. */
const shown = (p: Page) => button(p, "Copy wallet address").innerText();
const shortForm = (address: string) => address.slice(0, 6) + "…" + address.slice(-4);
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
async function more(p: Page, name: string) {
  await mobileTab(p, "Settings");
  await p.getByRole("button", { name: new RegExp("^" + name) }).click();
}
async function pay(p: Page, hold = false) {
  await mobileTab(p, "Send");
  await p.getByLabel("Recipient").fill(recipient);
  await p.getByLabel("Amount in test ETH").fill("0.01");
  await click(p, "Review payment");
  await click(p, "Sign and send");
  await p.getByText(hold ? /Payment · pending/ : "Payment included").waitFor();
}
let p: Page | undefined;
try {
  p = await open("/app");
  await p.getByText("Create your Qrypt wallet").waitFor();
  await protect(p, "Create");
  await button(p, "Verify a backup before funding").waitFor();
  await fits(p);
  const address = await button(p, "Copy address").innerText();
  await click(p, "Receive");
  await p.getByAltText("QR code for your address").waitFor();
  await p.keyboard.press("Escape");
  await click(p, "Verify a backup before funding");
  const old = await backup(p);
  await p.getByText("Open Daisugi faucet").waitFor();
  await mobileTab(p, "Home");
  await click(p, "Account 1");
  await p.getByRole("menuitem", { name: "Add account" }).click();
  await protect(p, "Create");
  assert.notEqual(await button(p, "Copy address").innerText(), address);
  await click(p, "Account 2");
  await p.getByRole("menuitem", { name: "Account 1" }).click();
  await p.locator("#unlock-password").waitFor();
  await p.goto(site + "/app?network=hegota");
  await p.getByText(/Unsupported account or network/).waitFor();
  await p.goto(site + "/app");
  await p.locator("#unlock-password").waitFor();
  const check = await open("/app");
  await check.setViewportSize({ width: 1280, height: 800 });
  await restore(check, old);
  assert.equal(await button(check, "Copy address").innerText(), address);
  await fits(check);
  await click(check, "Under the hood");
  await click(check, "Keep open beside wallet");
  await click(check, "Portfolio");
  await check.getByRole("link", { name: "Open transaction inspector" }).waitFor();
  await fits(check);
  await check.setViewportSize({ width: 375, height: 812 });
  await button(check, "Home").waitFor();
  await fits(check);
  await mobileTab(check, "Send");
  await check.getByLabel("Recipient").waitFor();
  await check.goBack();
  await button(check, "Copy address").waitFor();
  await check.context().close();
  await p.locator("#unlock-password").fill(password);
  await click(p, "Unlock with password");
  assert.equal(await button(p, "Copy address").innerText(), address);
  funds = 10n ** 18n;
  await p.goto(site + "/app");
  await p.getByText("1.00", { exact: true }).waitFor();
  wrongChain = true;
  await click(p, "Refresh balance");
  await p.getByText(/Wrong network/).waitFor();
  wrongChain = false;
  await click(p, "Refresh balance");
  await pay(p);
  assert.equal(nonce, 2n);
  assert.equal(receipt?.payer.toLowerCase(), address.toLowerCase());
  await p.getByRole("combobox", { name: "Asset" }).selectOption({ label: "USDC" });
  await p.getByLabel("Recipient").fill(recipient);
  await p.getByLabel("Amount in test USDC").fill("1.0000001");
  await click(p, "Review payment");
  await p.getByText(/up to 6 decimal/).waitFor();
  await p.getByLabel("Amount in test USDC").fill("6");
  await click(p, "Review payment");
  await p.getByText(/Insufficient USDC/).waitFor();
  await p.getByLabel("Amount in test USDC").fill("1.25");
  await click(p, "Review payment");
  await click(p, "Sign and send");
  await mobileTab(p, "Home");
  await p.getByText("3.75", { exact: true }).first().waitFor();
  await mobileTab(p, "Activity");
  await p.getByText(/^Payment · .* · included/).first().waitFor();
  await p.getByText("Onchain token activity").click();
  await click(p, "Load transfers");
  await p.getByText(/Sent 1.25 USDC to/).waitFor();
  await p.getByText(/0.01 ETH →/).waitFor();
  assert.equal(nonce, 3n);
  await click(p, "Swap");
  await p.getByLabel("Amount in test USDC").fill("0.1");
  await click(p, "Get swap quote");
  await p.getByText(/Minimum received/).waitFor();
  await button(p, "Back").last().click();
  const cdp = await p.context().newCDPSession(p);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    },
  });
  saving = true;
  await more(p, "Back up");
  await click(p, "Save passkey recovery");
  await p.getByText("Encrypted passkey recovery saved.").waitFor();
  const staleRecovery = recovery;
  assert(staleRecovery);
  await more(p, "Rotate key");
  await click(p, "Prepare new key");
  const rotated = await backup(p);
  await click(p, "Sign and send");
  await p.getByText("Rotation included").waitFor();
  await more(p, "Under the hood");
  await click(p, "Check app signature");
  await p.getByText(/ERC-1271 proof verified/).waitFor();
  const opened = p.waitForEvent("popup");
  await p.evaluate((address) => {
    window.addEventListener("message", (event) => {
      if (event.origin !== location.origin) return;
      if (event.data.type === "qrypt:ready")
        win!.postMessage(
          {
            type: "qrypt:request",
            request: { method: "personal_sign", id: "demo", params: ["test app approval", address] },
          },
          location.origin,
        );
      if (event.data.type === "qrypt:response") document.title = String(event.data.response.result?.length);
    });
    const win = window.open("/connect?transport=popup", "test");
  }, address);
  const approval = await opened;
  await click(approval, "Sign message");
  await p.waitForFunction(() => document.title === "15482");
  assert.equal(await p.evaluate(() => localStorage.getItem("eyrie.vault")), null);
  if (!approval.isClosed()) await approval.waitForEvent("close");
  await p.bringToFront();
  await more(p, "Back up");
  await click(p, "Save passkey recovery");
  await p.getByText("Encrypted passkey recovery saved.").waitFor();
  const currentRecovery = recovery;
  assert(currentRecovery && currentRecovery.id === staleRecovery.id);
  assert.notDeepEqual(currentRecovery.record, staleRecovery.record);
  // Keep the original vault intact. Only the virtual authenticator and the
  // encrypted server record are available at this second origin.
  await p.goto(recoverySite + "/app");
  await button(p, "Recover with passkey").waitFor();
  assert.equal(await p.evaluate(() => Object.keys(localStorage).some((k) => k.endsWith(".vault"))), false);
  // A server can return an older, correctly encrypted record for this credential.
  recovery = staleRecovery;
  await click(p, "Recover with passkey");
  await p.getByText(/This recovery no longer controls the account/).waitFor();
  await p.reload();
  await button(p, "Recover with passkey").waitFor();
  recovery = currentRecovery;
  await click(p, "Recover with passkey");
  assert.equal(await shown(p), shortForm(address));
  await more(p, "Under the hood");
  await click(p, "Check app signature");
  await p.getByText(/ERC-1271 proof verified/).waitFor();
  saving = false;
  console.log("PASS dapp popup signature, stale passkey rejection, fresh-origin recovery and recovered app proof");
  await p.context().close();
  for (const file of [old, rotated]) {
    p = await open("/app");
    await restore(p, file);
    if (file === old) await p.getByText(/no longer controls/).waitFor();
    else {
      assert.equal(await shown(p), shortForm(address));
      await pay(p);
      assert.equal(nonce, 5n);
      delayReceipt = true;
      failExecution = true;
      await pay(p, true);
      await more(p, "Under the hood");
      assert(await button(p, "Check app signature").isDisabled());
      await p.reload();
      await p.getByText(/Payment · pending/).waitFor();
      delayReceipt = false;
      await click(p, "Refresh balance");
      await p.getByText(/Payment · failed/).waitFor();
      assert.equal(nonce, 6n);
      failExecution = false;
      denySponsor = true;
      await mobileTab(p, "Send");
      await p.getByRole("combobox", { name: "Asset" }).selectOption({ label: "USDC" });
      await p.getByLabel("Recipient").fill(recipient);
      await p.getByLabel("Amount in test USDC").fill("1.25");
      await p.getByRole("checkbox").check();
      await click(p, "Review payment");
      await p.getByText(/Sponsor repayment/).waitFor();
      await click(p, "Sign and send");
      await p.getByText("Sponsor denied test payment").waitFor();
      assert.equal(nonce, 6n);
      denySponsor = false;
      omitLog = true;
      await p.getByRole("checkbox").uncheck();
      await click(p, "Review payment");
      await click(p, "Sign and send");
      await p.getByText(/Payment · unconfirmed/).waitFor();
      assert.equal(nonce, 7n);
      console.log("PASS sponsor refusal without fallback and missing transfer log");
    }
    await p.context().close();
  }
  if (process.argv.includes("--extension")) {
    const dist = resolve("extension/dist");
    const extension = await chromium.launchPersistentContext("", {
      channel: "chromium",
      headless: true,
      args: [
        "--host-resolver-rules=MAP * ~NOTFOUND",
        "--disable-extensions-except=" + dist,
        "--load-extension=" + dist,
      ],
    });
    try {
      await intercept(extension);
      const worker = extension.serviceWorkers()[0] ?? (await extension.waitForEvent("serviceworker"));
      p = await extension.newPage();
      p.setDefaultTimeout(8000);
      p.on("pageerror", (e) => console.error(e.message));
      const base = "chrome-extension://" + new URL(worker.url()).host;
      const popup = await extension.newPage();
      popup.setDefaultTimeout(8000);
      await popup.setViewportSize({ width: 360, height: 600 });
      await popup.goto(base + "/popup.html");
      await button(popup, "Set up in a tab").waitFor();
      await fits(popup);
      await popup.getByText("Falcon demo", { exact: true }).click();
      await popup.waitForURL(/profile=falcon/);
      await popup.close();
      await p.goto(base + "/wallet.html");
      await restore(p, rotated);
      assert.equal(await shown(p), shortForm(address));
      await click(p, "Under the hood");
      await click(p, "Check app signature");
      await p.getByText(/ERC-1271 proof verified/).waitFor();
      const reopened = await extension.newPage();
      reopened.setDefaultTimeout(8000);
      await reopened.setViewportSize({ width: 360, height: 600 });
      await reopened.goto(base + "/popup.html");
      await reopened.locator("#unlock-password").fill(password);
      await click(reopened, "Unlock with password");
      assert.equal(await shown(reopened), shortForm(address));
      await fits(reopened);
      await mobileTab(reopened, "Send");
      await reopened.getByLabel("Recipient").waitFor();
      await fits(reopened);
      const tabEvent = extension.waitForEvent("page", { timeout: 8000 });
      await more(reopened, "Back up");
      const backupTab = await tabEvent;
      await backupTab.waitForURL(base + "/wallet.html#backup", { timeout: 8000 });
      await backupTab.locator("#unlock-password").waitFor({ timeout: 8000 });
      await backupTab.close();
      await click(reopened, "Lock wallet");
      await reopened.locator("#unlock-password").waitFor();
      console.log("PASS extension setup, Falcon entry, restore, WASM proof, popup unlock, navigation and lock");
    } catch (e) {
      if (p && !p.isClosed()) console.error(await p.locator("body").innerText());
      throw e;
    } finally {
      await extension.close();
    }
  }
  assert.deepEqual(failures, []);
  console.log(
    "PASS ERC-20 payment, history, precision and balance guards, multi-account onboarding, QR receive, unsupported network, backup, lock, chain guard, activation, rotation, ERC-1271, stale and current restore, repeat payment, pending reload and failed frame",
  );
} catch (e) {
  if (p && !p.isClosed()) console.error(await p.locator("body").innerText());
  throw e;
} finally {
  await browser.close();
}
