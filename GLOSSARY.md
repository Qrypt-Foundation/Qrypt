# Qrypt wallet

Qrypt is a post-quantum Ethereum wallet for test networks. These are the words we use for its keys, accounts and fees.

## Language

### Phrase and keys

**Recovery phrase**:
The 24 words from which every key of every account in a wallet comes. Whoever holds the words controls those accounts.
_Avoid_: seed phrase, mnemonic, backup, secret phrase

**Key**:
A leanSPHINCS key pair from the recovery phrase that signs for one account. An account accepts only its current key, and each key can make a limited number of signatures.
_Avoid_: signer, keypair, private key

**Key index**:
The position of a key in an account's sequence of keys, starting at 0. The key at index 0 is the account's first key.
_Avoid_: key number, nonce, counter

### Accounts

**Account**:
A smart account on a network that holds funds and is controlled by one key at a time. Its address always comes from its first key, whichever key is current. One recovery phrase holds many accounts, named Account 1, Account 2 and so on.
_Avoid_: wallet, address, vault

**Rotation**:
Moving an account from its current key to the key at the next key index of the same recovery phrase. The address, the funds and the recovery phrase stay the same, so no new backup is needed. The action is called "Rotate key".
_Avoid_: key change, rekey, migration

**Replace recovery phrase**:
Creating a new recovery phrase and a new account at that phrase's address, then moving the funds to it. The old account is not closed and stays usable from the old phrase.
_Avoid_: change phrase, reset phrase, rotate phrase

### Fees

**Sponsor**:
The Qrypt service that covers an account's network fee in test ETH, so the account needs no ETH of its own. The account repays the sponsor in test USDC in the same transaction that used the fee.
_Avoid_: paymaster, relayer, gas payer

**Gas station**:
How the sponsor normally covers a fee: it sends the account the test ETH it is short of, against a payment the user has already signed. The account then pays its own fee and repays the sponsor in test USDC.
_Avoid_: faucet, top-up service, paymaster

### Network and status

**Network**:
The Ethereum test network a Qrypt wallet runs on, one at a time, currently a Hegotá devnet. Accounts and balances on one network do not exist on another.
_Avoid_: chain, environment, devnet (on its own)

**Developer preview**:
Qrypt's status until the canonical post-quantum account and the wallet standards ship. It runs on a test network with test assets only.
_Avoid_: beta, launch, release, production
