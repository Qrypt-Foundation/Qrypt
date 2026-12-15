// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {falconProduct8} from "ETHFALCON/ZKNOX_NTT_falcon8.sol";
import {_s2NormCompact} from "ETHFALCON/ZKNOX_NTT_falcon_fused.sol";
import {sigBound} from "ETHFALCON/ZKNOX_falcon_utils.sol";

/// Falcon-512 verifier with a keccak256 hash-to-point (ZKNOX `hashToPointEVM`'s counter-mode stream) instead of
/// NIST SHAKE256, which alone costs about 478k gas. The lattice check is ZKNOX's eight-lane `falcon_core8` NTT
/// (ETHFALCON `012e080`, experimental, unaudited). About 295k gas per verify.
///
/// The wallet's signer is noble Falcon patched to the same hash-to-point (see the pnpm patch for noble post-quantum under patches/).
contract QryptFalconVerifier {
    bytes4 internal constant MAGIC = 0x024ad318; // bytes4(keccak256("verify(bytes,bytes32,bytes)"))
    bytes4 internal constant FAIL = 0xffffffff;
    uint256 internal constant KEY_LEN = 1024;
    uint256 internal constant SALT_LEN = 40;
    uint256 internal constant SIG_LEN = SALT_LEN + 1024;

    /// `pubkey` is the NTT-domain key in ZKNOX's compact layout, `sig` is `salt(40) || compact(s2)`.
    function verify(bytes calldata pubkey, bytes32 digest, bytes calldata sig) external pure returns (bytes4) {
        return _verify(pubkey, digest, sig);
    }

    function _verify(bytes calldata pubkey, bytes32 digest, bytes calldata sig) internal pure returns (bytes4) {
        if (pubkey.length != KEY_LEN || sig.length != SIG_LEN) return FAIL;
        uint256[] memory ntth = new uint256[](32);
        uint256[] memory s2 = new uint256[](32);
        bytes32 seed;
        assembly ("memory-safe") {
            calldatacopy(add(ntth, 32), pubkey.offset, KEY_LEN)
            calldatacopy(add(s2, 32), add(sig.offset, SALT_LEN), 1024)
            let m := mload(0x40)
            calldatacopy(m, sig.offset, SALT_LEN)
            mstore(add(m, SALT_LEN), digest)
            seed := keccak256(m, 72)
        }
        (uint256 outOfRange, uint256 norm) = _s2NormCompact(s2);
        if (outOfRange != 0) return FAIL;
        norm += _hashToPointNormS1(seed, falconProduct8(s2, ntth));
        return norm <= sigBound ? MAGIC : FAIL;
    }

    /// Streams c = HashToPoint(salt || digest) from keccak256(seed || uint64 counter) in 16-bit big-endian draws,
    /// keeping draws below 5q, and accumulates ||c - s2*h||^2 against `s1` in falcon_core8's lane layout.
    function _hashToPointNormS1(bytes32 seed, uint256[] memory s1) private pure returns (uint256 norm) {
        assembly ("memory-safe") {
            let s1p := add(s1, 32)
            let ext := mload(0x40)
            mstore(ext, seed)
            let i := 0
            for { let ctr := 0 } lt(i, 512) { ctr := add(ctr, 1) } {
                mstore(add(ext, 32), shl(192, ctr))
                let buf := keccak256(ext, 40)
                for { let j := 240 } and(lt(j, 256), lt(i, 512)) { j := sub(j, 16) } {
                    let v := and(shr(j, buf), 0xffff)
                    if lt(v, 61445) {
                        let lane := and(shr(shl(5, and(i, 7)), mload(add(s1p, shl(5, shr(3, i))))), 0xffffffff)
                        let d := sub(mod(add(v, lane), 12289), 6144)
                        norm := add(norm, mul(d, d))
                        i := add(i, 1)
                    }
                }
            }
        }
    }
}
