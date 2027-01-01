# Messages to the PQ wallet working group

**Drafts. Not posted.** Qrypt posts these itself. Written on 2 January 2027, before the PQ accounts call on 5 January ([PQ-EL Breakout #2](https://github.com/ethereum/pm/issues/2362)). They replace the devnet-0 draft of December.

Who: a Telegram message to Derek Chiang (Ethlabs), who offered at [PQAI #001](https://forkcast.org/calls/pqai/001/) to add wallet teams, and named Mislav Javor and Ryan McPeck as well. The introduction goes first. The second message also works as a comment on the call's issue, without its first line.

## 1. Introduction

Hi Derek, I'm Yash from Qrypt. On the December PQAI call you invited wallet teams to the working group on interoperability, and we'd like to join.

Qrypt is an open source post-quantum wallet that runs on Hegotá today. Every transaction is an EIP-8141 frame transaction signed with leanSPHINCS in the browser. It works as a web app, on the phone and as a browser extension:

- one 24-word phrase for all keys, derived as in lean-sphincs #117
- key rotation at the same address
- ERC-1271 for dapps, and atomic swaps
- no ETH needed to start: a gas station tops the account up, and the same transaction repays it in test USDC

It's a developer preview on devnet-1, with test assets only, and it has not been audited.

You can try it at https://www.qrypt.money. The code is at https://github.com/Qrypt-Foundation/Qrypt.

We have a working frames account with rotation and ERC-1271, and tests that run against the live devnet. We're happy to run other teams' test cases on it, and to share what broke for us.

## 2. Before the call on 5 January

Hi all, three questions from the wallet side before Tuesday's call on PQ accounts.

**1. Will EIPs #13074 be in devnet-2?** It puts the hash of the leanSPHINCS key in the claim. We're not against it: one rule for all schemes makes sense, and one storage word is nicer for accounts too. But it matters a lot when it lands. Our account contract has the 40-byte key and the `0x2828` prefix built in, so the new verifier would refuse it, and because the address comes from the initcode, every account would get a new address. On a devnet that's fine. It would be good to settle the claim format before the freeze on 16 to 18 January, so that no wallet ships an account it has to replace.

**2. What should an account contract assume about claims?** We learned this the hard way: an account that builds the claim from a raw key breaks when the format changes. Would it help to recommend that accounts store the verifier and an opaque claim key, and treat both as data? That could go into the account standard.

**3. ERC-1271 in the default account.** #13025, #13003 and #12993 all add it, in different ways. That is the one thing that keeps us on a custom account. Is there a favourite, and is devnet-2 realistic?

One data point that may help: a contract account like ours can't use the new deploy frame. By our calculation it needs about 704,000 state gas to deploy, and the prefix allows 500,000. A small account that delegates to shared code fits, at about 231,000.

We can test any of these on a devnet as soon as there is a client branch.
