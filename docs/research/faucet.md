# Why NiceTry received 7 ETH and Qrypt hit CONTRACT_ADDR

[Research index](README.md) · 13 December 2026 · Daisugi devnet-0, chain 701563864

**Both wallets can be smart accounts. The decisive difference is when the account gets code.** Qrypt pays to deploy at signup. NiceTry calculates an address locally and can deploy on the first send. Incoming ETH alone does not deploy it. The faucet checks the destination before it starts a mining session. Changing Falcon to SPHINCS would leave this problem intact.

## Evidence from the two addresses

The user supplied a rejection screenshot, a NiceTry “SPHINCS · Native Frames” screenshot and the full public recipient. These observations come from [Daisugi JSON-RPC](https://rpc.daisugi-devnet-0.ethpandaops.io) using [our network record](../../deployments/701563864.json). Addresses are abbreviated here. The transaction link identifies the public recipient.

| Read | NiceTry 0x0d11…06f4 | Qrypt 0xba23…2189 |
|---|---|---|
| Code at block 175577 | Empty | 571 bytes |
| At block 177025 | 7 test ETH, nonce 0, empty code | 0 ETH, nonce 1 |
| Additional check | 0 ETH and empty code at 175576, 7 ETH and empty code at 175577 | At head 177013 the runtime matched the deployment artifact and slot 0 held the configured Falcon verifier |

[The payout](https://explorer.daisugi.fyi/tx/0x5f24058f3ce68f9d8e5a390b23d0609d76794c752a0121f8768a5daed160e36d) was a successful type 2 transfer of 7 × 10¹⁸ wei costing 21,000 gas in block 175577. That is a transfer of existing devnet ETH. The screenshots and user report identify it as the faucet claim. The transfer itself does not identify the web session. The displayed dollar equivalent has no cash value.

To repeat the comparison, use `eth_getTransactionReceipt` and `eth_getTransactionByHash` for the linked hash, then `eth_getCode`, `eth_getBalance` and `eth_getTransactionCount` at the stated block tags. Code alone cannot distinguish an unused smart account address from an ordinary key address. The wallet distribution explains which one this is.

## Follow the code

1. [PoWFaucet v2.6.0](https://github.com/pk910/PoWFaucet/blob/v2.6.0/src/modules/ethinfo/EthInfoModule.ts#L40-L45) raises this exact error when contract denial is enabled. Its [wallet manager](https://github.com/pk910/PoWFaucet/blob/v2.6.0/src/eth/EthWalletManager.ts) checks for nonempty bytecode with an exception for `0xef0100` delegation. [Tests](https://github.com/pk910/PoWFaucet/blob/v2.6.0/tests/modules/EthInfoModule.spec.ts) cover both. Version taken from the screenshot. The [public configuration](https://faucet.daisugi-devnet-0.ethpandaops.io/api/getFaucetConfig) confirms native ETH. The server build was not independently attested.
2. [Qrypt's client](../../app/src/lib/qpay.ts#L113-L130) predicts a [CREATE2 address](../../packages/frametx/src/account.ts) from deployment code, verifier and initial key. [Onboarding](../../app/api/onboard.ts) spends operator ETH to deploy and mint 100 test USDC. The conventional [contract runtime](../../contracts/src/QryptAccount.yul#L21-L35) is present when the user copies the address. This enables immediate signatures, backup authentication and [sponsor checks](../../packages/frametx/src/sponsor.ts).
3. The supplied [contracts repository](https://github.com/RivaLabs-Core/Post-Quantum-AA-Infra) covers several account families. Its Daisugi instructions and the [older wallet branch](https://github.com/RivaLabs-Core/NiceTry-Wallet/blob/aa1e753e680c37c9f29328b5e7c3d529853272d6/docs/daisugi-testnet.md) describe chain 1337. Using these alone would lead to the wrong comparison.
4. I inspected the [NiceTry distribution](https://nicetry.xyz/NiceTry-Daisugi.zip) linked by [NiceTry](https://nicetry.xyz/) as text in memory, without running it. Manifest 3.0.0.0, archive SHA-256 `5a6574717b930a7da802e3cad50324a1e3806334d20183b763d87c9fa9e98b25`. In `chunks/networks.js` around character 21467, the native configuration uses 701563864 and factory `0x605C0B9e96313679805deF28e5CBDf11Bc6d7579`. In `chunks/password-strength.js` around 219740–220900 and 223261–225012, the bundled wallet derives a CREATE2 proxy address bound to a leanSPHINCS key, checks code and conditionally prepends factory `createAccount` before verification and execution. This matches the observed state. The exact installed build and first outbound send remain unverified. After deployment expect the same contract restriction, subject to operator policy.

## What we missed and what to do

I treated successful operator funding and sponsored sends as evidence of a complete onboarding path. They never exercised a user pasting a deployed address into the public ETH faucet. The [demo dapp](../../app/src/routes/dapp.tsx) dispenses tEUR. That is a separate service. The missing check belongs in our product acceptance criteria.

**For this existing account**, use sponsored transfers while the service is available. For an ETH balance, receive a normal transfer from an already funded account you control on the same devnet. A read-only `eth_call` with empty data and one wei to Qrypt returned successfully. Allow gas for contract execution beyond the bare 21,000 and first deployment on the sending side. I also simulated 0.01 ETH from the supplied NiceTry address to Qrypt. The call succeeded and the RPC estimated **21,206 gas** for the receiving call. That excludes NiceTry deployment, verification and other frame costs. Its distributed build estimates the call and budgets at least 100,000 gas for it. A small test transfer with gas left over is prudent. No funds were sent. There is no need to recreate Qrypt, export a key or mine again.

**For new accounts**, keep instant deployment as the baseline. Explain how to receive ETH, expose sponsor availability, and consider an operator-approved small native stipend or requesting contract support. Bound abuse and track treasury cost. A second experimental route could show an undeployed address first, with conspicuous activation requirements. Do not depend on a faucet policy loophole. Anyone with the necessary public inputs may deploy first. A funded address with no working activation path is a worse failure.

Before choosing deferred deployment, prove activation with the operator offline, recover the exact original address from backup, test deployment races and wrong networks, and measure first-spend cost. Our 33 storage writes and 2M deployment budget differ radically from a small proxy. Check validation limits before combining deployment and verification. Preserve current accounts. Test predeployment signatures with [ERC-6492](https://eips.ethereum.org/EIPS/eip-6492) only where verifiers support it. Track funding success and first **spend** separately.
