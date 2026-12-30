# The gas station takes a signed transaction

Qrypt accounts start with test USDC and no test ETH, so something has to cover their network fee. The first design let the sponsor pay inside the user's transaction, with a `pay` frame next to the account's own. The EIP-8141 text that devnet-1 pins ([`19ca3abf`](https://github.com/ethereum/EIPs/blob/19ca3abf6cd6c1ded15cc53ac2dfc9f414987ab0/EIPS/eip-8141.md)) keeps that valid in a block, but its public mempool carries only transactions whose sender approves its own payment. reth, geth and nethermind all refused the `pay` frame on 23 December 2026 ([evidence](../../spikes/local-devnet1/README.md#clients-that-work)). So the gas station is the normal path, not a fallback, and it has to be safe to leave on.

The wallet builds and signs its transaction once. If the account cannot cover the maximum fee, the wallet sends the signed bytes to `POST /api/station`. The server checks the transaction, sends the account exactly the test ETH it lacks, and submits the signed transaction once that has landed. The wallet submits the same bytes too, so either one is enough. The transaction's first call repays the top-up and the cost of sending it in test USDC.

The signed transaction is the authentication. Its leanSPHINCS proof shows that the caller holds the account's current key, and its repay call shows that the sponsor is paid back when it lands. The server also requires the exact station layout, account v3, the current nonce, a maximum fee within the cap, a repay that covers the shortfall the server computes itself, and an account that holds that USDC. Within one function instance it sends one account at most one maximum fee per nonce, the highest it asked with. Two instances that serve the same account at the same moment can each send that much.

The server decides how sponsorship works, through `SPONSOR_MODE`: `station` (the default), `pay` or `off`. `GET /api/sponsor` reports it, so every wallet and installed extension follows without a new build.

## Considered options

- **A top-up for any account that asks**, with a fixed amount and threshold, as the first station did. Rejected. The request proved nothing, so anyone could spend the whole daily cap by naming other people's accounts, and nothing tied a top-up to a repayment.
- **A separate signed request**, as the recovery and push APIs use. Rejected. It proves the key but not the repayment, and it costs the user a second signature from a key with a limited number of them.
- **Trying the `pay` frame first**, and falling back when a node refuses it. Rejected. Every wallet would learn the same refusal again and use sponsor allowance for it. A node that accepted the frame without passing it on would leave the payment pending.
- **Sending the sponsored transaction to a block builder directly.** Rejected. It needs a private path into a devnet that nobody runs for us, and it hides whether Qrypt works on the public network.

## Consequences

- An account's first payment takes two transactions and about one extra block, because the top-up must land before the payment is submitted.
- Unused fee stays in the account as test ETH, so later top-ups are smaller. When the account can cover the fee, the wallet pays for itself, repays nothing and never calls the station.
- The sponsor carries a risk it did not have with the `pay` frame. The station submits what it paid for, so silence is not enough to keep a top-up. But a user can race another transaction to the same nonce, one that does not repay, and no check stops that. The loss is bounded by the shares of the day that one account and one network may take, and by the daily cap.
- The limits are only as strong as where they are counted. The daily cap uses the sponsor's own balance and nonce, so all instances share it while the Blob store holds where the day began. The shares per account and network are in each instance's memory. The bound that always holds is the sponsor's balance, so it is funded for a few days and not more.
- Someone with many addresses can use up a day's cap, as with any free sponsor. The loss is one day of sponsorship of test ETH.
- In `pay` mode nothing expires a co-signature, so it counts until the account's nonce has passed it.
- If a public mempool later admits paymasters, `SPONSOR_MODE=pay` turns the first design back on.

Decided 23 December 2026. It replaces decision 11 of the devnet-1 plan, which tried the `pay` frame first.
