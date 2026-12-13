// Qrypt account that starts on a leanSPHINCS key and migrates in place to Falcon-512, keeping its address and code.
// EIP-8141 frame transactions on Nethermind af50ed1917 (the Daisugi opcode set). Spike only, no security review.
//
// Identity: initcode = INIT || leanPk(32). INIT copies the runtime and the appended key, so the runtime ends with
// the 32-byte leanSPHINCS public key and the CREATE2 address commits to it. There is no factory, proxy or shared
// implementation: the only external code is the two pinned verifiers below and the CREATE2 deployer.
//
// State: storage slot 0 holds keccak256(nttFalconKey). Zero means lean mode. setFalconKey writes it, so the code
// and its hash never change. There is no way back to zero, so after migration the lean key authorizes nothing.
//
// VERIFY (caller 0xaa):
//   lean mode    no frame data; signature 0 is a 7740-byte leanSPHINCS signature over the sig hash
//   falcon mode  frame data is the 1024-byte NTT-domain key witness; signature 0 is a 1064-byte Falcon signature
//
// setFalconKey(bytes nttKey, bytes falconSig), only from the account itself (a SENDER frame approved by the current
// key). falconSig must be the new key's signature over
//   keccak256(abi.encode(KEY_TYPEHASH, chainid, address, previousCommitment, keccak256(nttKey)))
// so the account cannot be moved to a key nobody holds, and a proof cannot be reused on another chain, account or
// from another starting key.
//
// Frame opcodes, all through verbatim (first argument on top of the stack):
//   0xaa APPROVE(offset, length, scope)  0xb0 TXPARAM(index)  0xb3 FRAMEPARAM(frameIndex, param)
//   0xb4 SIGPARAM(sigIndex, param)       0xb5 SIGDATACOPY(memOffset, dataOffset, length, sigIndex)
object "QryptMigratingAccount" {
    code {
        let size := sub(codesize(), dataoffset("runtime"))
        codecopy(0, dataoffset("runtime"), size)
        return(0, size)
    }
    object "runtime" {
        code {
            if eq(caller(), 0xaa) {
                let commitment := sload(0)
                switch commitment
                case 0 {
                    if calldatasize() { revert(0, 0) }
                    if iszero(eq(verbatim_2i_1o(hex"b4", 0, 3), 7740)) { revert(0, 0) }
                    verbatim_4i_0o(hex"b5", 0x84, 0, 7740, 0)
                    if iszero(callLean(verbatim_1i_1o(hex"b0", 8))) { revert(0, 0) }
                }
                default {
                    if iszero(eq(calldatasize(), 1024)) { revert(0, 0) }
                    calldatacopy(0x84, 0, 1024)
                    if iszero(eq(keccak256(0x84, 1024), commitment)) { revert(0, 0) }
                    if iszero(eq(verbatim_2i_1o(hex"b4", 0, 3), 1064)) { revert(0, 0) }
                    mstore(0x24, verbatim_1i_1o(hex"b0", 8))
                    verbatim_4i_0o(hex"b5", 0x4a4, 0, 1064, 0)
                    if iszero(callFalcon()) { revert(0, 0) }
                }
                // Approve exactly the scope this frame's flags allow: 3 self-pays, 2 leaves payment to a sponsor.
                verbatim_3i_0o(hex"aa", 0, 0, verbatim_2i_1o(hex"b3", verbatim_1i_1o(hex"b0", 0x0a), 6))
            }

            if iszero(calldatasize()) { stop() }

            switch shr(224, calldataload(0))
            // isValidSignature(bytes32 hash, bytes signature)
            //   lean mode: signature = leanSig(7740); falcon mode: signature = falconSig(1064) || nttKey(1024)
            case 0x1626ba7e {
                if iszero(eq(calldataload(0x24), 64)) { revert(0, 0) }
                let length := calldataload(0x44)
                let commitment := sload(0)
                let result := 0xffffffff
                switch commitment
                case 0 {
                    if and(eq(length, 7740), iszero(lt(calldatasize(), add(0x64, 7740)))) {
                        calldatacopy(0x84, 0x64, 7740)
                        if callLean(calldataload(4)) { result := 0x1626ba7e }
                    }
                }
                default {
                    if and(eq(length, 2088), iszero(lt(calldatasize(), add(0x64, 2088)))) {
                        calldatacopy(0x84, add(0x64, 1064), 1024)
                        if eq(keccak256(0x84, 1024), commitment) {
                            mstore(0x24, calldataload(4))
                            calldatacopy(0x4a4, 0x64, 1064)
                            if callFalcon() { result := 0x1626ba7e }
                        }
                    }
                }
                mstore(0, shl(224, result))
                return(0, 32)
            }
            // setFalconKey(bytes nttKey, bytes falconSig): strict ABI layout, key at 0x84, signature at 0x4a4
            case 0x1a16a6ee {
                if iszero(eq(caller(), address())) { revert(0, 0) }
                if iszero(and(eq(calldataload(0x04), 0x40), eq(calldataload(0x24), 0x460))) { revert(0, 0) }
                if iszero(and(eq(calldataload(0x44), 1024), eq(calldataload(0x464), 1064))) { revert(0, 0) }
                if lt(calldatasize(), add(0x484, 1064)) { revert(0, 0) }
                let previous := sload(0)
                calldatacopy(0x84, 0x64, 1024)
                let next := keccak256(0x84, 1024)
                if eq(next, previous) { revert(0, 0) }
                // keccak256("QryptFalconKey(uint256 chainId,address account,bytes32 previous,bytes32 next)")
                mstore(0xa00, 0xf038c1d7c04ce2924c7f32486235799056397c6b44f45932d49e60cb8e7c7c59)
                mstore(0xa20, chainid())
                mstore(0xa40, address())
                mstore(0xa60, previous)
                mstore(0xa80, next)
                mstore(0x24, keccak256(0xa00, 0xa0))
                calldatacopy(0x4a4, 0x484, 1064)
                if iszero(callFalcon()) { revert(0, 0) }
                sstore(0, next)
                // FalconKeySet(bytes32 indexed previous, bytes32 indexed next); previous is zero for the migration
                log3(0, 0, 0x834a973e54924f5999049e478764167ca3436eeb5727dd328fff1162efcf8987, previous, next)
                stop()
            }
            // keyCommitment(): zero while the lean key is in charge
            case 0x7d576ed1 {
                mstore(0, sload(0))
                return(0, 32)
            }
            // leanPublicKey()
            case 0x57a51c69 {
                codecopy(0, sub(codesize(), 32), 32)
                return(0, 32)
            }
            // leanVerifier()
            case 0x1885a6fe {
                mstore(0, 0x6965c62ad830067492f1b5528aaef376a4ac4f76)
                return(0, 32)
            }
            // falconVerifier()
            case 0xce750dd7 {
                mstore(0, 0x1a6b5134731c8412c47ac88eff29a9937a9c269a)
                return(0, 32)
            }
            default { revert(0, 0) }

            // Expects the 7740-byte signature at 0x84. Lays out verify(bytes32 pk, bytes32 msg, bytes sig) around it,
            // byte for byte as the historical Daisugi lean account does, and requires the verifier to return 1.
            function callLean(message) -> ok {
                mstore(0x00, shl(224, 0xde12c640))
                codecopy(0x04, sub(codesize(), 32), 32)
                mstore(0x24, message)
                mstore(0x44, 0x60)
                mstore(0x64, 7740)
                let success := staticcall(gas(), 0x6965c62ad830067492f1b5528aaef376a4ac4f76, 0, 0x1ec0, 0, 0x20)
                ok := and(success, and(eq(returndatasize(), 0x20), eq(mload(0), 1)))
            }

            // Expects the digest at 0x24, the key at 0x84 and the signature at 0x4a4; lays out
            // verify(bytes pubkey, bytes32 digest, bytes sig) around them and checks the verifier's magic value.
            function callFalcon() -> ok {
                mstore(0x00, shl(224, 0x024ad318))
                mstore(0x04, 0x60)
                mstore(0x44, 0x480)
                mstore(0x64, 1024)
                mstore(0x484, 1064)
                mstore(0x8cc, 0)
                mstore(0x900, 0)
                let success := staticcall(gas(), 0x1a6b5134731c8412c47ac88eff29a9937a9c269a, 0, 0x8e4, 0x900, 0x20)
                ok := and(success, and(eq(returndatasize(), 0x20), eq(shr(224, mload(0x900)), 0x024ad318)))
            }
        }
    }
}
