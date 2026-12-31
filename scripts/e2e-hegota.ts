// The Hegotá wallet, live on the Hegotá network in networks.json, through the real UI on a desktop viewport:
// create (24 words shown, three typed back, a wrong word refused) -> onboard (test USDC at an address without code, no ETH)
// -> USDC payment through the gas station -> mint -> fund ETH -> ETH payment, its fee now in the account's own test ETH ->
// the phrase read back from Settings -> Rotate key to the next index -> payment with the new key -> dapp signMessage
// (ERC-1271) -> send the whole test USDC balance, which leaves none for a repay and needs none. Restoring from the phrase
// in a fresh browser is in e2e-web.ts, more of the gas station in e2e-station.ts.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { formatUnits, parseEther, type Address } from "viem";
import {
  RECIPIENT,
  SHOTS,
  TEUR,
  USDC,
  WALLET,
  assertPaid,
  balanceOf,
  button,
  click,
  create,
  faucetTakes,
  ethOf,
  evidence,
  go,
  keyOf,
  showPhrase,
  shot,
  signAndSettle,
  step,
  summary,
  until,
  watch,
  repaidIn,
} from "./lib/hegota-wallet-e2e.ts";

const browser = await chromium.launch({ channel: "chromium", headless: true });
let page: Page | undefined;

async function pay(p: Page, address: Address, opts: { to?: Address; amount: string; asset: string }) {
  await go(p, "Send");
  await p.locator("#asset").getByRole("button", { name: opts.asset, exact: true }).click();
  await p.locator("#send-to").fill(opts.to ?? RECIPIENT);
  await p.locator("#send-amount").fill(opts.amount);
  await click(p, "Review payment");
  await p.getByText(/Network fee [0-9.]+ test USDC|Maximum network fee/).waitFor();
  return signAndSettle(p, address);
}

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = watch(context);
  page = await context.newPage();
  const p = page;

  {
    // 1. Create and onboard: 100 test USDC and no ETH, at an address the public faucet still takes.
    const { pk, address, phrase, onboard } = await create(p, { wrongFirst: true });
    step("created a wallet from a 24-word phrase (a wrong word was refused first); onboarding answered", { address, onboard });
    assert(await faucetTakes(address), "a new account has no code, so the public faucet takes its address");
    await until("100 test USDC", async () => (await balanceOf(USDC, address)) === 100_000_000n);
    assert.equal(await ethOf(address), 0n);
    await p.getByText("100.00").first().waitFor({ timeout: 30_000 });
    step("onboarded: no code yet, 100 test USDC, zero ETH", { shot: await shot(p, "01-onboarded") });

    // 2. USDC payment from a zero-ETH account, topped up by the gas station.
    let r = await pay(p, address, { amount: "1", asset: "USDC" });
    assertPaid(r, address, "station");
    assert(!(await faucetTakes(address)), "the first payment created the account");
    assert((await repaidIn(r.receipt)) > 0n, "sponsor repaid in USDC");
    step("1 test USDC payment from a zero-ETH account, through the gas station", { ...summary(r.receipt), fee: r.attempt.fee, shot: await shot(p, "02-station-payment") });

    // 3. Mint test tEUR.
    await go(p, "Portfolio");
    await click(p, "Get 100 test tEUR");
    await p.getByText("Review test tokens").waitFor();
    const eurBefore = await balanceOf(TEUR, address);
    r = await signAndSettle(p, address);
    assert.equal((await balanceOf(TEUR, address)) - eurBefore, 100_000_000n);
    step("minted 100 test tEUR", summary(r.receipt));

    // 4. Test ETH the way a user gets it, then an ETH payment. The account's own test ETH goes first, so the sponsor is not asked.
    // Never send it from a key here instead: that hid that the public faucet refuses Qrypt accounts, which are contracts.
    assert.equal(await p.locator('a[href*="faucet"]').count(), 0, "no link to the public faucet, which refuses the account from here on");
    const ethBefore = await ethOf(address);
    await click(p, "Get test ETH");
    await p.getByText("Test ETH is on its way").waitFor();
    await until("0.01 test ETH", async () => (await ethOf(address)) === ethBefore + 10n ** 16n);
    await p.getByText(/^0\.010\d*( test)?( ETH)?$/).first().waitFor({ timeout: 60_000 });
    step("one click gave the account 0.01 test ETH", { address });
    await p.reload();
    await button(p, "Copy wallet address").waitFor();
    r = await pay(p, address, { amount: "0.001", asset: "ETH" });
    assertPaid(r, address, "self");
    assert.equal(await repaidIn(r.receipt), 0n, "no repay");
    step("0.001 test ETH payment, fee in the account's own test ETH", { ...summary(r.receipt), fee: r.attempt.fee });

    // 5. Rotation: read the phrase back, then move to the next key index. No backup step.
    await go(p, "Recovery phrase");
    assert.equal(await showPhrase(p), phrase, "Settings shows the phrase the wallet was created with");
    await go(p, "Rotate key");
    await click(p, "Rotate to the next key");
    await p.getByText("Review key rotation").waitFor();
    const before = await keyOf(address);
    r = await signAndSettle(p, address);
    const after = await keyOf(address);
    assert.notEqual(after, before);
    assert.equal(before, pk.toLowerCase());
    step("rotated to the next key index at the same address", { ...summary(r.receipt), keyBefore: before, keyAfter: after });
    await until("the wallet to adopt the new key", async () => {
      await p.reload();
      await button(p, "Copy wallet address").waitFor();
      return (await p.getByText("This key no longer controls").count()) === 0;
    });
    r = await pay(p, address, { amount: "0.5", asset: "USDC" });
    assertPaid(r, address, "self");
    step("paid 0.5 test USDC with the new key", summary(r.receipt));

    // 6. A dapp asks for personal_sign; the account approves the hash onchain and the dapp's ERC-1271 check passes.
    await p.goto(WALLET + "/dapp");
    let popup = p.waitForEvent("popup");
    await p.getByRole("button", { name: "Connect" }).last().click();
    let approval = await popup;
    // The approval window closes a moment after it answers; a request before then would land in that same window.
    const closed = approval.waitForEvent("close");
    await click(approval, "Connect");
    await closed;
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

    // 7. The whole test USDC balance: with the fee in test ETH, none of it has to stay behind.
    const left = await balanceOf(USDC, address);
    r = await pay(p, address, { amount: formatUnits(left, 6), asset: "USDC" });
    assertPaid(r, address, "self");
    assert.equal(await balanceOf(USDC, address), 0n);
    step("sent the whole test USDC balance, fee in test ETH", { ...summary(r.receipt), fee: r.attempt.fee });
    await go(p, "Activity");
    step("activity after the main run", { shot: await shot(p, "07-activity") });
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

