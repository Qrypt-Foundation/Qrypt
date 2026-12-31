// Uniswap v4 swaps in the Hegotá wallet, live on the network in networks.json through the real UI, from a zero-ETH account:
// USDC -> tEUR as one atomic batch with the fee repaid in USDC, then a swap whose quote is inflated tenfold so the swap
// frame fails: the approvals roll back with it, and only the sponsor repay (outside the batch) lands.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { encodeFunctionData, erc20Abi, getAddress, toHex, type Address } from "viem";
import { deployment } from "../packages/protocol/src/deployment.ts";
import { read } from "./lib/hegota-live.ts";
import {
  SHOTS,
  TEUR,
  USDC,
  assertPaid,
  balanceOf,
  click,
  create,
  faucetTakes,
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

const quoter = deployment.uniswap.quoter.toLowerCase();
const permit2 = getAddress(deployment.uniswap.permit2);
const allowance = async (owner: Address) =>
  BigInt(
    await read(
      "eth_call",
      { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "allowance", args: [owner, permit2] }) },
      "latest"
    )
  );

async function quote(p: Page, amount: string) {
  await go(p, "Swap");
  await p.locator("#asset").getByRole("button", { name: "USDC", exact: true }).click();
  await p.locator("#receive-asset").getByRole("button", { name: "tEUR", exact: true }).click();
  await p.locator("#send-amount").fill(amount);
  await click(p, "Get swap quote");
  await p.getByText("Review swap").waitFor({ timeout: 60_000 });
}

const browser = await chromium.launch({ channel: "chromium", headless: true });
let page: Page | undefined;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const errors = watch(context);
  page = await context.newPage();
  const p = page;
  const { address } = await create(p);
  assert(await faucetTakes(address), "a new account has no code, so the public faucet takes its address");
  await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);
  await p.reload();
  await p.getByText("100.00").first().waitFor();
  step("onboarded a zero-ETH account", { address });

  const eur0 = await balanceOf(TEUR, address);
  await quote(p, "5");
  await shot(p, "swap-review");
  const ok = await signAndSettle(p, address);
  const gained = (await balanceOf(TEUR, address)) - eur0;
  assert(gained > 4_000_000n, "received tEUR");
  assertPaid(ok, address, "station");
  assert.equal(await allowance(address), 0n);
  step("swapped 5 test USDC for test tEUR in one atomic batch, fee in USDC", {
    ...summary(ok.receipt),
    tEUR: Number(gained) / 1e6,
    fee: ok.attempt.fee,
  });

  // Inflate the quote tenfold, so the swap's minimum output cannot be met onchain.
  await p.route("**/api/hegota", async (route) => {
    const body = route.request().postDataJSON();
    const quotes = [body].flat().filter((c) => c.method === "eth_call" && c.params?.[0]?.to?.toLowerCase() === quoter);
    if (!quotes.length) return route.continue();
    const res = await route.fetch();
    const json = await res.json();
    for (const answer of [json].flat())
      if (answer.result && quotes.some((c) => c.id === answer.id)) {
        const out = BigInt("0x" + answer.result.slice(2, 66)) * 10n;
        answer.result = toHex(out, { size: 32 }) + answer.result.slice(66);
      }
    return route.fulfill({ json });
  });
  const usdc1 = await balanceOf(USDC, address);
  await quote(p, "5");
  const bad = await signAndSettle(p, address, "failed");
  await p.unroute("**/api/hegota");
  const last = bad.receipt.frameReceipts!.at(-1)!;
  assert(last.outcome ? last.outcome === "failed" : Number(last.status) === 0, "the swap frame failed");
  assert.equal(await allowance(address), 0n, "the Permit2 approval rolled back");
  const repaid = await repaidIn(bad.receipt);
  assert(repaid > 0n, "the repay outside the batch landed");
  assert.equal(usdc1 - (await balanceOf(USDC, address)), repaid, "the account lost only the fee");
  await p.getByText(/Swap · failed/).first().waitFor();
  step("a swap that cannot meet its minimum rolled back; only the USDC fee was charged", {
    ...summary(bad.receipt),
    repaidUsdc: Number(repaid) / 1e6,
    shot: await shot(p, "swap-rolled-back"),
  });
  assert.deepEqual(errors, []);
  writeFileSync(join(SHOTS, "evidence-swap.json"), JSON.stringify(evidence, null, 1));
  console.log("PASS live swaps; evidence in " + SHOTS);
} catch (e) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(SHOTS, "failure-swap.png"), fullPage: true }).catch(() => undefined);
    console.error((await page.locator("body").innerText().catch(() => "")).slice(0, 1500));
  }
  throw e;
} finally {
  await browser.close();
}
