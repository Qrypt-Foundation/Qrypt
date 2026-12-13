# Demo script (4 minutes, plus 3 minutes of Q&A)

> **Historical.** This describes the ETHGlobal Mumbai 2026 build on the ethrex EIP-8141 devnet (chain 1337), which is gone. Qrypt now runs on the Daisugi devnet with a different design (no alt mempool, no staking, a gas sponsor instead of the paymaster contract, keccak hash-to-point). See the [README](../README.md) and [docs/architecture.md](architecture.md) for how it works today.

**Setup before going on stage:**
- The sidecar and tunnel are running detached (see `docs/runbook.md`). The app is live at https://qrypt.money.
- Browser tab 1: https://qrypt.money (the landing page). Click **Open app** once beforehand so an account exists, then go back.
- Browser tab 2: the explorer, open on the last transaction (link in the README).
- Run `pnpm send` once to warm up. Check the account shows USDC and 0 ETH.
- In the app, open **Under the hood** and press **Keep open beside wallet**, so the inspector stays beside Send (it's remembered).
- Backup: the recorded video (`docs/media/`, made on the day).

## 0:00 to 0:30. The problem

> "Ethereum accounts are secured by ECDSA, which a quantum computer breaks. Post-quantum signatures exist. Falcon-512 can be verified onchain for about 0.7M gas. But EIP-8141 gives the canonical mempool a 100k validation cap. So a post-quantum account can't get a transaction in today. Also, a new user holds USDC, not ETH, so they can't pay gas without a relayer or a paymaster company."

## 0:30 to 1:00. The account

Scroll the landing page once: the hero, the four-frame diagram, and the gas bars (100k cap, 724k Falcon, 1M staked budget). Click **Open app**.

Show Portfolio: the USDC balance, the assets with **0 ETH**, and the activity. Click **Send** in the sidebar. The pinned panel on the right is "Under the hood": what the network sees.

> "No ECDSA key exists for this account. Its only rule is a Falcon-512 signature, checked by code in its own VERIFY frame."

Open the **Frames and gas** tab. There are four frames. Two VERIFY frames are the validation, and two SENDER frames are the gas repayment and the payment. There is no bundler, no relayer and no paymaster server.

## 1:00 to 2:15. Send

Switch back to **Mempools**. Press **Review payment**: the dialog shows the fee in USDC and "ETH spent 0". Press **Sign and send**. While it runs:

> "The browser just signed with Falcon in a few milliseconds. The same signed transaction now goes to three mempools."

Read out the three gates as they fill in:
1. **Canonical, rejected.** "Prefix gas budget exceeds MAX_VERIFY_GAS. That's EIP-8141's 100k rule."
2. **Hosted alt mempool, admitted.** "The organisers lifted all validation limits on this node mid-event. Before that it rejected us with '1,050,100 exceeds 100,000', and the explorer still has that record. Unlimited isn't a rule a public mempool can keep."
3. **Qrypt alt mempool, admitted, then OnChain.** "Ours admits it under a bounded budget. We implemented the ERC-8421 draft's per-entity budget. The staked account gets up to 1M, and the unstaked paymaster stays under 100k. We sent it upstream as a PR."

The status card on the left shows sent 5 USDC, fee about 0.017 USDC, and **ETH spent 0 wei**. The inspector shows the block and per-frame gas; the Frames tab now shows this transaction's measured gas against the 100k cap line.

## 2:15 to 3:00. Try to break it

Open the **Stress tests** tab in the inspector.

- **Tamper signature.** The transaction is rejected at frame 0 with `BadFalconSignature()`. Nothing is charged, and the balance is unchanged.
- **Underpay gas fee.** The transaction is rejected at frame 1 with `FeeTooLow(fee, quote)`. The paymaster's rule is enforced by code, not by a server.

## 3:00 to 3:30. It's a whole wallet

First, **Swap** in the sidebar: 10 USDC to tEUR. The review shows the minimum received, price impact, the fee in USDC and "Uniswap v4 · USDC → tEUR". Press **Swap**: one Falcon-signed transaction with approve, a one-block Permit2 allowance and the Universal Router swap as an atomic batch, and 0 ETH.

> "Uniswap v4, deployed on this devnet. A post-quantum account swaps with zero ETH, and if the price moves past my minimum, the whole batch undoes itself."

Then click the Qrypt icon in the toolbar: the same wallet as a popup. Hit **Fullscreen** for the dashboard tab, then open https://qrypt.money/dapp in a new tab.

1. The dapp lists **Qrypt** (found through EIP-6963). Click **Connect**; approve in the Qrypt window that pops up.
2. **Sign in with Qrypt.** "Signature verified onchain via ERC-1271": a Falcon signature, checked by the account itself.
3. **Claim 50 tEUR.** The dapp sent a plain `eth_sendTransaction`; Qrypt turned it into a frame transaction and paid the gas in USDC. Switch back to the wallet: tEUR is in the asset list and the activity.

> "Any dapp that speaks EIP-1193 works, by popup or extension. The key never leaves the wallet."

**If there's time, on two phones** (Qrypt installed on both, notifications on for B): on phone B, open Receive and type 2. On phone A, tap **Scan**, point it at B's QR, then **Pay 2.00 USDC** with Face ID. Phone B buzzes with "Received 2.00 USDC" a few seconds after the block.

## 3:30 to 3:45. Proof

Switch to the explorer tab and show the block that included our transaction on the public devnet. Point at the README numbers: about 700k gas for the Falcon VERIFY, 7x the canonical cap.

## 3:45 to 4:00. Close

> "Qrypt is a post-quantum wallet with zero ETH and no middlemen: payments, any token, dapps, backup and key rotation. It works today on the public devnet because the alt mempool can admit expensive validation for staked accounts. That's the exact case the EF prize describes. Our BUDGET-010 patch is the piece that makes it possible."

## Likely questions

| Question | Answer |
|---|---|
| Why not run the Falcon check in a later frame? | Then the payer pays before the signature is checked, so anyone could drain the paymaster with bad signatures. The check has to happen in VERIFY, before APPROVE. |
| Why does the account need stake? | Under ERC-8421, stake buys the larger validation budget. It's refundable, and its spendable ETH stays 0. |
| Is the verifier safe? | It's ZKNOX's experimental falcon8 core behind our adapter, and it's unaudited. Swapping in an audited verifier only changes one address. |
| What stops paymaster griefing? | In VERIFY, the paymaster checks that the repay frame pays at least the quote and that the sender holds the USDC. A remaining gap: it charges on max cost, and a post-op refund is future work. |
| Why a mock USDC? | Real USDC is a proxy. Reading its implementation slot during validation is a non-associated storage read, which would need the paymaster to be staked too. |
| How does it reach the chain? | Our sidecar relays admitted transactions through ethrex's privileged frame-transaction submit, which is how the alt-mempool miner path works on this devnet. |
