// The Hegotá wallet, live on devnet-0, through the real UI on a desktop viewport:
// create -> onboard (test USDC, no ETH) -> sponsored USDC payment -> mint -> fund ETH -> self-paid ETH payment ->
// backup -> key rotation -> sponsored payment with the new key -> dapp signMessage (ERC-1271) -> a legacy v1 account
// with ETH, moved to the upgraded account. Restoring a backup in a fresh browser is in e2e-web.ts.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180. QRYPT_ONLY=legacy runs one part.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { encodeFunctionData, getAddress, keccak256, parseAbi, parseEther, type Address, type Hex } from "viem";
import { identity } from "../packages/protocol/src/hegota-account/index.ts";
import { read } from "./lib/hegota-live.ts";
import {
  RECIPIENT,
  SHOTS,
  SPONSOR,
  TEUR,
  USDC,
  WALLET,
  FILE_PASSWORD,
  balanceOf,
  button,
  click,
  create,
  deployed,
  ethOf,
  evidence,
  fundEth,
  go,
  shot,
  signAndSettle,
  step,
  summary,
  until,
  watch,
} from "./lib/hegota-wallet-e2e.ts";

const only = process.env.QRYPT_ONLY;
const browser = await chromium.launch({ channel: "chromium", headless: true });
let page: Page | undefined;

async function pay(p: Page, address: Address, opts: { to?: Address; amount: string; asset: string; usdcFee?: boolean }) {
  await go(p, "Send");
  await p.locator("#asset").getByRole("button", { name: opts.asset, exact: true }).click();
  await p.locator("#send-to").fill(opts.to ?? RECIPIENT);
  await p.locator("#send-amount").fill(opts.amount);
  if (opts.usdcFee) await p.getByRole("switch", { name: "Pay the network fee in test USDC" }).click();
  await click(p, "Review payment");
  await p.getByText(/Network fee [0-9.]+ test USDC|Maximum network fee/).waitFor();
  return signAndSettle(p, address);
}
async function backup(p: Page) {
  await p.getByLabel("Backup password").fill(FILE_PASSWORD);
  const download = p.waitForEvent("download");
  await click(p, "Download backup");
  const file = await (await download).path();
  await p.getByLabel("Reopen backup file").setInputFiles(file);
  await click(p, "Verify backup");
  return file;
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = watch(context);
  page = await context.newPage();
  const p = page;

  if (!only || only === "main") {
    // 1. Create and onboard: a deployed v2 account with 100 test USDC and no ETH.
    const { pk, address, onboard } = await create(p);
    step("created a wallet; onboarding answered", { address, onboard });
    await deployed(address);
    await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);
    assert.equal(await ethOf(address), 0n);
    await p.getByText("100.00").first().waitFor({ timeout: 30_000 });
    step("onboarded: deployed, 100 test USDC, zero ETH", { shot: await shot(p, "01-onboarded") });

    // 2. Sponsored USDC payment from a zero-ETH account.
    const sponsorBefore = await balanceOf(USDC, SPONSOR);
    let r = await pay(p, address, { amount: "1", asset: "USDC" });
    assert.equal(r.receipt.payer?.toLowerCase(), SPONSOR.toLowerCase());
    assert((await balanceOf(USDC, SPONSOR)) > sponsorBefore, "sponsor repaid in USDC");
    step("sponsored 1 test USDC payment from a zero-ETH account", { ...summary(r.receipt), fee: r.attempt.fee, shot: await shot(p, "02-sponsored-payment") });

    // 3. Mint test tEUR.
    await go(p, "Portfolio");
    await click(p, "Get 100 test tEUR");
    await p.getByText("Review test tokens").waitFor();
    const eurBefore = await balanceOf(TEUR, address);
    r = await signAndSettle(p, address);
    assert.equal((await balanceOf(TEUR, address)) - eurBefore, 100_000_000n);
    step("minted 100 test tEUR (sponsored)", summary(r.receipt));

    // 4. Fund test ETH, then a self-paid ETH payment.
    const funded = await fundEth(address, parseEther("0.01"));
    step("funded 0.01 test ETH from the devnet deployer", { tx: funded.transactionHash, block: Number(funded.blockNumber) });
    await p.reload();
    await button(p, "Copy wallet address").waitFor();
    r = await pay(p, address, { amount: "0.001", asset: "ETH" });
    assert.equal(r.receipt.payer?.toLowerCase(), address.toLowerCase(), "self-paid");
    step("self-paid 0.001 test ETH payment", { ...summary(r.receipt), fee: r.attempt.fee });

    // 5. Rotation: back up the next key, sign with both keys, then pay with the new key at the same address.
    await go(p, "Backup");
    await backup(p);
    await p.getByText("Backup verified").waitFor();
    await go(p, "Rotate key");
    await click(p, "Prepare new key");
    await p.getByText("Back up your next key").waitFor();
    await backup(p);
    await p.getByText("Review key change").waitFor();
    const [, before] = (await readSigner(address)) as [Address, Hex];
    r = await signAndSettle(p, address);
    const [, after] = (await readSigner(address)) as [Address, Hex];
    assert.notEqual(after, before);
    assert.equal(before, keccak256(pk));
    step("rotated the signing key at the same address", { ...summary(r.receipt), keyHashBefore: before, keyHashAfter: after });
    await until("the wallet to adopt the new key", async () => {
      await p.reload();
      await button(p, "Copy wallet address").waitFor();
      return (await p.getByText("This key no longer controls").count()) === 0;
    });
    r = await pay(p, address, { amount: "0.5", asset: "USDC", usdcFee: true });
    assert.equal(r.receipt.payer?.toLowerCase(), SPONSOR.toLowerCase());
    step("paid 0.5 test USDC with the new key (fee in USDC by choice)", summary(r.receipt));

    // 6. A dapp asks for personal_sign; the account approves the hash onchain and the dapp's ERC-1271 check passes.
    await p.goto(WALLET + "/dapp");
    let popup = p.waitForEvent("popup");
    await p.getByRole("button", { name: "Connect" }).last().click();
    let approval = await popup;
    await click(approval, "Connect");
    await p.getByText("Hegotá test ETH ·").waitFor();
    popup = p.waitForEvent("popup");
    await click(p, "Sign a message");
    approval = await popup;
    await approval.getByText("Signing records your approval onchain").waitFor();
    await shot(approval, "06-dapp-sign-approval");
    await click(approval, "Sign message");
    await p.getByText(/The account (accepted|rejected) the signature/).waitFor({ timeout: 300_000 });
    assert.equal(await p.getByText("The account accepted the signature (ERC-1271).").count(), 1);
    const signLog = await p.locator("text=personal_sign").count();
    step("dapp personal_sign: the account accepted the signature (ERC-1271)", { signLog, shot: await shot(p, "06-dapp-signed") });
    await p.goto(WALLET + "/app");
    await button(p, "Copy wallet address").waitFor();
    await go(p, "Activity");
    step("activity after the main run", { shot: await shot(p, "07-activity") });
  }

  if (!only || only === "legacy") {
    // 7. A first-release (v1) account of a fresh key holds test ETH: the wallet shows it and moves it to v2.
    const fresh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const q = await fresh.newPage();
    const { pk, address } = await create(q);
    const v1 = getAddress(identity(pk).address);
    const funded = await fundEth(v1, parseEther("0.005"));
    step("funded the key's v1 address", { v1, upgraded: address, tx: funded.transactionHash });
    await q.reload();
    await q.getByText("Your account has an upgrade").waitFor({ timeout: 60_000 });
    assert.equal(await button(q, "Copy wallet address").getAttribute("title"), v1);
    step("the wallet shows the earlier account with a move action", { shot: await shot(q, "08-legacy") });
    await click(q, "Move to your upgraded account");
    await q.getByText("Everything except the network fee moves").waitFor();
    const before = await ethOf(address);
    const r = await signAndSettle(q, v1);
    assert(r.receipt.frameReceipts?.every((f) => Number(f.status) === 1));
    const moved = (await ethOf(address)) - before;
    assert(moved > parseEther("0.0049"), "moved almost everything");
    await until("the upgraded account view", async () => {
      await q.reload();
      return (await button(q, "Copy wallet address").getAttribute("title")) === address;
    });
    step("moved the v1 ETH to the upgraded account, which the wallet now shows", {
      ...summary(r.receipt),
      moved: moved.toString(),
      dust: (await ethOf(v1)).toString(),
      shot: await shot(q, "09-after-move"),
    });
    await fresh.close();
  }
  assert.deepEqual(errors, []);
  writeFileSync(join(SHOTS, "evidence.json"), JSON.stringify(evidence, null, 1));
  console.log("PASS live Hegotá wallet; evidence in " + SHOTS);
} catch (e) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(SHOTS, "failure.png"), fullPage: true }).catch(() => undefined);
    console.error((await page.locator("body").innerText().catch(() => "")).slice(0, 1500));
  }
  writeFileSync(join(SHOTS, "evidence.json"), JSON.stringify(evidence, null, 1));
  throw e;
} finally {
  await browser.close();
}

async function readSigner(account: Address) {
  const out = await read<Hex>("eth_call", { to: account, data: encodeFunctionData({ abi: parseAbi(["function signer() view returns (address, bytes32)"]), functionName: "signer" }) }, "latest");
  return [getAddress("0x" + out.slice(26, 66)), ("0x" + out.slice(66, 130)) as Hex];
}
