// Qrypt account for EIP-8141 frame transactions (Nethermind Daisugi opcode set).
//
// Storage: slot 0 holds the Falcon verifier, slots 1..32 the 1024-byte NTT-domain Falcon public key.
// Initcode is this object followed by 32 bytes of verifier address and the 1024-byte key.
//
// A VERIFY frame (caller ENTRY_POINT) checks the ARBITRARY signature at index 0 against the canonical signature
// hash and approves exactly the scope the frame's flags allow, so the account works both as `self_verify`
// (pays its own gas in ETH) and as `only_verify` (a sponsor's `pay` frame follows).
object "QryptAccount" {
    code {
        let argsAt := sub(codesize(), 1056)
        codecopy(0, argsAt, 1056)
        sstore(0, mload(0))
        for { let i := 0 } lt(i, 32) { i := add(i, 1) } {
            sstore(add(i, 1), mload(add(32, shl(5, i))))
        }
        let size := datasize("runtime")
        datacopy(0, dataoffset("runtime"), size)
        return(0, size)
    }
    object "runtime" {
        code {
            if eq(caller(), 0xaa) {
                if iszero(eq(verbatim_2i_1o(hex"b4", 0, 3), 1064)) { revert(0, 0) }
                mstore(0x24, verbatim_1i_1o(hex"b0", 8))
                verbatim_4i_0o(hex"b5", 0x4a4, 0, 1064, 0)
                if iszero(callVerifier()) { revert(0, 0) }
                let scope := verbatim_2i_1o(hex"b3", verbatim_1i_1o(hex"b0", 0x0a), 6)
                verbatim_3i_0o(hex"aa", 0, 0, scope)
            }

            if iszero(calldatasize()) { stop() }

            switch shr(224, calldataload(0))
            // isValidSignature(bytes32,bytes)
            case 0x1626ba7e {
                let sigAt := add(4, calldataload(0x24))
                let result := 0xffffffff
                if eq(calldataload(sigAt), 1064) {
                    mstore(0x24, calldataload(4))
                    calldatacopy(0x4a4, add(sigAt, 32), 1064)
                    if callVerifier() { result := 0x1626ba7e }
                }
                mstore(0, shl(224, result))
                return(0, 32)
            }
            // rotateKey(bytes)
            case 0xf19310c3 {
                onlySelf()
                let keyAt := add(4, calldataload(4))
                if iszero(eq(calldataload(keyAt), 1024)) { revert(0, 0) }
                let oldHash := keyHash()
                for { let i := 0 } lt(i, 32) { i := add(i, 1) } {
                    sstore(add(i, 1), calldataload(add(add(keyAt, 32), shl(5, i))))
                }
                // KeyRotated(bytes32 indexed oldKeyHash, bytes32 indexed newKeyHash)
                log3(0, 0, 0xfd183d4c203ab892b8e846399280cb7c663e815d951950a167386a86af9fbe54, oldHash, keyHash())
                stop()
            }
            // setVerifier(address)
            case 0x5437988d {
                onlySelf()
                sstore(0, and(calldataload(4), 0xffffffffffffffffffffffffffffffffffffffff))
                stop()
            }
            // falconPubkey()
            case 0xeb83b808 {
                mstore(0, 0x20)
                mstore(0x20, 1024)
                for { let i := 0 } lt(i, 32) { i := add(i, 1) } {
                    mstore(add(0x40, shl(5, i)), sload(add(i, 1)))
                }
                return(0, 0x440)
            }
            // verifier()
            case 0x2b7ac3f3 {
                mstore(0, sload(0))
                return(0, 32)
            }
            default { revert(0, 0) }

            // Expects the digest at 0x24 and the 1064-byte signature at 0x4a4; lays out
            // verify(bytes pubkey, bytes32 digest, bytes sig) around them and checks for its magic value.
            function callVerifier() -> ok {
                mstore(0x00, shl(224, 0x024ad318))
                mstore(0x04, 0x60)
                mstore(0x44, 0x480)
                mstore(0x64, 1024)
                for { let i := 0 } lt(i, 32) { i := add(i, 1) } {
                    mstore(add(0x84, shl(5, i)), sload(add(i, 1)))
                }
                mstore(0x484, 1064)
                mstore(0x8cc, 0)
                let v := sload(0)
                mstore(0x900, 0)
                let success := staticcall(gas(), v, 0, 0x8e4, 0x900, 0x20)
                ok := and(success, and(eq(returndatasize(), 0x20), eq(shr(224, mload(0x900)), 0x024ad318)))
            }

            function onlySelf() {
                if iszero(eq(caller(), address())) { revert(0, 0) }
            }

            function keyHash() -> h {
                for { let i := 0 } lt(i, 32) { i := add(i, 1) } {
                    mstore(add(0x1000, shl(5, i)), sload(add(i, 1)))
                }
                h := keccak256(0x1000, 1024)
            }
        }
    }
}
