// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {QryptFalconVerifier} from "./QryptFalconVerifier.sol";

/// EIP-8141 contract verifier for Falcon-512 (keccak hash-to-point). A PROOF frame calls it in the pure context with
/// `key(32) || msg(32) || pubkey(1024, NTT domain) || sig(1064)`; the claim holds only if the call returns.
/// `key` is keccak256(pubkey), so accounts store one word and the proof carries the key.
contract QryptFalconProofVerifier is QryptFalconVerifier {
    uint256 internal constant INPUT_LEN = 64 + KEY_LEN + SIG_LEN;

    fallback() external {
        if (msg.data.length != INPUT_LEN) revert();
        bytes32 key = bytes32(msg.data[0:32]);
        bytes32 digest = bytes32(msg.data[32:64]);
        bytes calldata pubkey = msg.data[64:64 + KEY_LEN];
        if (keccak256(pubkey) != key) revert();
        if (_verify(pubkey, digest, msg.data[64 + KEY_LEN:]) != MAGIC) revert();
    }
}
