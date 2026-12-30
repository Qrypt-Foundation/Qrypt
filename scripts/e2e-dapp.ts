// The demo dapp at /dapp with the website wallet's popup provider (nothing installed), live on the Hegotá network in networks.json: connect,
// sign a message and check it through ERC-1271, sign typed data, and send a small test USDC payment.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { encodeFunctionData, getAddress, hashTypedData, parseAbi, type Hex } from "viem";
import { chainIdHex, network } from "../packages/protocol/src/networks.ts";
import { read, waitReceipt } from "./lib/hegota-live.ts";
import { SHOTS, SPONSOR, USDC, WALLET, balanceOf, click, create, faucetTakes, evidence, shot, step, summary, until, watch } from "./lib/hegota-wallet-e2e.ts";

const TIP_JAR = getAddress("0x000000000000000000000000000000000000dEaD");
const browser = await chromium.launch({ channel: "chromium", headless: true });
let page: Page | undefined;
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const errors = watch(context);
  const p = (page = await context.newPage());
  const { address } = await create(p);
  assert(await faucetTakes(address), "a new account has no code, so the public faucet takes its address");
  await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);

  await p.goto(WALLET + "/dapp");
  let popup = p.waitForEvent("popup");
  await p.getByRole("button", { name: "Connect" }).last().click();
  let approval = await popup;
  // The approval window closes a moment after it answers; a request before then would land in that same window.
  const closed = approval.waitForEvent("close");
  await click(approval, "Connect");
  await closed;
  await p.getByText("Hegotá test ETH ·").waitFor();
  assert.equal(await p.getByText("eth_chainId").count(), 1);
  step("popup provider connected on chain " + chainIdHex, { address, shot: await shot(p, "d1-connected") });

  popup = p.waitForEvent("popup");
  await click(p, "Sign a message");
  approval = await popup;
  await approval.getByText("Signing records your approval onchain").waitFor();
  await approval.getByText(/Network fee [0-9.]+ test USDC/).waitFor();
  await shot(approval, "d2-approve-sign");
  await click(approval, "Sign message");
  await p.getByText(/The account (accepted|rejected) the signature/).waitFor({ timeout: 300_000 });
  assert.equal(await p.getByText("The account accepted the signature (ERC-1271).").count(), 1);
  step("personal_sign: the account accepted the signature through eth_call on the relay", { shot: await shot(p, "d3-signed") });

  // eth_signTypedData_v4, checked from this script against the node.
  const typed = {
    domain: { name: "Qrypt e2e", version: "1", chainId: Number(network.chainId) },
    types: { Mail: [{ name: "to", type: "address" }, { name: "contents", type: "string" }] },
    primaryType: "Mail",
    message: { to: TIP_JAR, contents: "hello " + Date.now() },
  } as const;
  const typedPopup = p.waitForEvent("popup");
  const signing = p.evaluate(
    async ([a, t]) => {
      // The dapp page keeps its provider in React state, so ask the popup provider for a fresh one over the same protocol.
      const w = window.open("/connect?transport=popup", "qrypt-typed", "width=440,height=720")!;
      return await new Promise<string>((resolve, reject) => {
        window.addEventListener("message", (e) => {
          if (e.source !== w) return;
          if (e.data.type === "qrypt:ready") w.postMessage({ type: "qrypt:request", request: { id: "t", method: "eth_signTypedData_v4", params: [a, t] } }, location.origin);
          if (e.data.type === "qrypt:response") ("error" in e.data.response ? reject(Error(e.data.response.error.message)) : resolve(e.data.response.result));
        });
      });
    },
    [address, JSON.stringify(typed)]
  );
  approval = await typedPopup;
  await approval.getByText(/Sign Mail for Qrypt e2e/).waitFor();
  await shot(approval, "d4-approve-typed");
  await click(approval, "Sign message");
  const signature = (await signing) as Hex;
  const verdict = await read<Hex>("eth_call", { to: address, data: encodeFunctionData({ abi: parseAbi(["function isValidSignature(bytes32,bytes) view returns (bytes4)"]), functionName: "isValidSignature", args: [hashTypedData(typed), signature] }) }, "latest");
  assert.equal(verdict.slice(0, 10), "0x1626ba7e");
  step("eth_signTypedData_v4 accepted by isValidSignature at the node", {});

  const before = await balanceOf(USDC, TIP_JAR);
  popup = p.waitForEvent("popup");
  await click(p, "Tip 0.01 test USDC");
  approval = await popup;
  await approval.getByText(/Network fee [0-9.]+ test USDC/).waitFor();
  await shot(approval, "d5-approve-send");
  await click(approval, "Sign and send");
  const included = p.getByText(/Tip included in block \d+/);
  await included.waitFor({ timeout: 300_000 });
  assert.equal((await balanceOf(USDC, TIP_JAR)) - before, 10_000n);
  const journal = await p.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.includes(".activity."));
    return k ? (JSON.parse(localStorage.getItem(k)!) as { hash: Hex }[]) : [];
  });
  const receipt = await waitReceipt(journal[0].hash);
  assert(receipt.frameReceipts!.every((f) => Number(f.status) === 1), "every frame succeeded");
  assert.equal(receipt.payer?.toLowerCase(), address.toLowerCase(), "the account pays its own gas");
  step("eth_sendTransaction: tipped 0.01 test USDC, shown as included", { shown: await included.textContent(), ...summary(receipt), payer: receipt.payer, sponsor: SPONSOR, shot: await shot(p, "d6-tipped") });
  assert.deepEqual(errors, []);
  writeFileSync(join(SHOTS, "evidence-dapp.json"), JSON.stringify(evidence, null, 1));
  console.log("PASS live demo dapp with the popup provider; evidence in " + SHOTS);
} catch (e) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(SHOTS, "failure-dapp.png"), fullPage: true }).catch(() => undefined);
    console.error((await page.locator("body").innerText().catch(() => "")).slice(0, 1500));
  }
  throw e;
} finally {
  await browser.close();
}
