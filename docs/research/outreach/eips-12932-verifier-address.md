# Comment for EIPs #12932

**Draft. Not posted.** Qrypt posts this itself, on [EIPs #12932](https://github.com/ethereum/EIPs/pull/12932). German (EVVM) asked the same question in chat at [PQAI #001](https://forkcast.org/calls/pqai/001/) 01:06:32 and again at 01:43:49. It went unanswered.

---

A wallet question about verifier addresses after activation.

Our account (Qrypt, on hegota-devnet-0) stores its verifier address next to its key. The keyed default account in #12975 does the same, with `verifier ‖ k ‖ key`. VERIFY checks HASCLAIM under that stored verifier. Rotation needs a claim from the current key under the stored verifier, plus a claim from the new key.

This PR changes what 0x81a3 accepts and keeps its address. On a devnet with a fresh genesis that is fine. After activation it would not be. If a verifier's parameters changed in place, every key stored against it would stop proving. The account could not rotate away, because rotation needs a valid claim from the current key. An account created with a post-quantum key, or an EOA that has moved to one and turned off ECDSA, has no other way in.

Will any change to a verifier's parameters after activation come with a new address, with the old address left working? If so, could the EIP say it in Security Considerations? Wallets could then store the verifier address without that risk.
