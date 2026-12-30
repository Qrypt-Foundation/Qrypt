# The recovery phrase is the root, and an address comes from the first key

Every key in a Qrypt wallet derives from one 24-word recovery phrase, as [lean-sphincs #117](https://github.com/ethereum/lean-sphincs/blob/6d62508f2339df4492dcfb134a72c4916d3de707/wallet/key-derivation.md) defines it. Account N uses path level `account' = N-1`. Its address always comes from that account's first key, at key index 0, even after the account has rotated to later keys. So the phrase alone finds every account, with no Qrypt service and no index to ask. After any restore the wallet reads the current key on-chain and rotates to the next index before it pays, as #117 requires. The words must be verified before the wallet opens. Passkey recovery stays as the convenient restore, and the encrypted backup file is removed.

The address is tied to the phrase, so a phrase cannot be swapped under an existing account. **Replace recovery phrase** therefore creates a new phrase and a new account at that phrase's address. It moves test ETH, test USDC and tEUR in one atomic transaction, with the fee repaid in test USDC when the account is short of test ETH, and lists any other visible tokens for a manual send. The old account stays usable from the old phrase.

## Considered options

- **An on-chain lookup from key to account**, such as a registry, so a new phrase could take over an old address. Rejected. Every restore would depend on a contract and an index of its events, and the registry would be one more thing to secure and to migrate when the canonical account arrives.
- **A Qrypt server lookup.** Rejected. A restore would then depend on Qrypt being up and honest. Our [first-payment plan](../research/first-payment.md) already requires that a user can restore and pay without Qrypt services.

## Consequences

Replace recovery phrase changes the address, so dapps, contacts and pay links that know the old address must be updated by hand. Tokens the wallet does not know stay behind until the user sends them.

Decided 19 December 2026.
