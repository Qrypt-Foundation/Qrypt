# An account begins with its first payment

Sign-up gives an address 100 test USDC and nothing else. Qrypt's server creates the account there right before its first transaction. The network's public faucet refuses every address that has code, and Qrypt used to deploy at sign-up, so no user could ever fund a wallet there. It stopped users on Daisugi, on devnet-0 and on devnet-1.

## Considered options

- **Deploy at sign-up and hand out test ETH ourselves.** We keep the button, which gives 0.01 test ETH. On its own it was not enough: a user who wants more has to be able to use the faucet.
- **A deposit address.** The wallet shows a plain address, and forwards what arrives there. It would work for every account at any time. Rejected: one more key to protect and one more step to explain.
- **A deploy frame in the first transaction**, as NiceTry did on Daisugi and as EIP-8141 allows since 24 December. Devnet-1's public mempool refuses it. Look again on devnet-2.

## Consequences

The first payment takes about one block longer and needs Qrypt's server, which any payment without test ETH needs anyway. From then on the faucet refuses the address, and the wallet stops pointing to it. A wallet that is restored before its first payment may share its key with another device, so ADR 0002 still holds: once the user approves something, Qrypt creates the account and moves it to a fresh key first, and the user reviews the payment again. A restore alone creates nothing. An account can hold assets before it exists, so "is it deployed" and "can it pay" are two questions in the code (`state.deployed` and `state.active`). Accounts made before 31 December 2026 were deployed at sign-up and stay contracts.

Decided 31 December 2026.
