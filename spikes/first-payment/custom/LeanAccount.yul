// Experimental Qrypt leanSPHINCS account for EIP-8141 frame transactions (Nethermind af50ed1917, Daisugi opcode set).
//
// Rendered by custom/generate.ts. The initcode is INIT || initialKey, where initialKey is the 32-byte
// leanSPHINCS public key PK.seed || PK.root. The constructor copies the runtime together with that suffix, so
// the key sits in the last 32 bytes of the deployed code and nothing is stored at creation. rotateKey writes
// the replacement key to storage slot 0, which then takes precedence. The code never changes after creation.
//
// Verification is a STATICCALL to the pinned stateless verifier verify(bytes32 pk, bytes32 msg, bytes sig)
// (selector 0xde12c640) whose address is a PUSH20 in this code. The verifier returns a 32-byte bool and
// reverts on a signature of the wrong length, which this code rules out first.
//
// Frame opcodes, all through verbatim (first argument on top of the stack):
//   0xaa APPROVE(offset, length, scope)  0xb0 TXPARAM(index)  0xb3 FRAMEPARAM(frameIndex, param)
//   0xb4 SIGPARAM(sigIndex, param)       0xb5 SIGDATACOPY(memOffset, dataOffset, length, sigIndex)
//
// Memory layout of the verifier call, shared by both paths:
//   0x00 selector  0x04 pk  0x24 msg  0x44 0x60  0x64 7740  0x84 signature (7740 bytes, zero padded to 7744)
object "QryptLeanAccount" {
    code {
        let size := sub(codesize(), dataoffset("runtime"))
        codecopy(0, dataoffset("runtime"), size)
        return(0, size)
    }
    object "runtime" {
        code {
            if eq(caller(), 0xaa) {
                // VERIFY: no frame data. Signature 0 is the 7740-byte leanSPHINCS signature over the sig hash.
                if calldatasize() { revert(0, 0) }
                if iszero(eq(verbatim_2i_1o(hex"b4", 0, 3), 7740)) { revert(0, 0) }
                verbatim_4i_0o(hex"b5", 0x84, 0, 7740, 0)
                if iszero(callVerifier(verbatim_1i_1o(hex"b0", 8))) { revert(0, 0) }
                // Approve exactly the scope this frame's flags allow: 3 self-pays, 2 leaves payment to a sponsor.
                verbatim_3i_0o(hex"aa", 0, 0, verbatim_2i_1o(hex"b3", verbatim_1i_1o(hex"b0", 0x0a), 6))
            }

            // Plain value transfers.
            if iszero(calldatasize()) { stop() }

            switch shr(224, calldataload(0))
            // isValidSignature(bytes32 hash, bytes signature). The signature is over the domain-separated digest
            // keccak256(TAG || chainid || address(this) || hash), never over hash itself, so an application
            // signature cannot double as a frame transaction signature or be replayed on another account.
            case 0x1626ba7e {
                let result := 0xffffffff
                if and(and(eq(calldataload(0x24), 0x40), eq(calldataload(0x44), 7740)), iszero(lt(calldatasize(), 7840))) {
                    mstore(0x00, __ERC1271_TAG__)
                    mstore(0x20, chainid())
                    mstore(0x40, address())
                    mstore(0x60, calldataload(4))
                    let digest := keccak256(0, 0x80)
                    calldatacopy(0x84, 0x64, 7740)
                    if callVerifier(digest) { result := 0x1626ba7e }
                }
                mstore(0, shl(224, result))
                return(0, 32)
            }
            // rotateKey(bytes32 next), only from the account itself (a SENDER frame the current key signed).
            case 0xf605d759 {
                if iszero(eq(caller(), address())) { revert(0, 0) }
                if iszero(eq(calldatasize(), 36)) { revert(0, 0) }
                if callvalue() { revert(0, 0) }
                let next := calldataload(4)
                if iszero(next) { revert(0, 0) }
                let previous := currentKey()
                sstore(0, next)
                // KeyRotated(bytes32 indexed previous, bytes32 indexed next)
                log3(0, 0, 0xfd183d4c203ab892b8e846399280cb7c663e815d951950a167386a86af9fbe54, previous, next)
                stop()
            }
            // publicKey()
            case 0x63ffab31 {
                mstore(0, currentKey())
                return(0, 32)
            }
            // verifier()
            case 0x2b7ac3f3 {
                mstore(0, __VERIFIER__)
                return(0, 32)
            }
            default { revert(0, 0) }

            function currentKey() -> k {
                k := sload(0)
                if iszero(k) {
                    codecopy(0, sub(codesize(), 32), 32)
                    k := mload(0)
                }
            }

            // Expects the signature at 0x84 and nothing written in [0x84 + 7740, 0x84 + 7744).
            function callVerifier(digest) -> ok {
                let pk := currentKey()
                mstore(0x00, shl(224, 0xde12c640))
                mstore(0x04, pk)
                mstore(0x24, digest)
                mstore(0x44, 0x60)
                mstore(0x64, 7740)
                let success := staticcall(gas(), __VERIFIER__, 0, 7876, 0, 0x20)
                ok := and(success, and(eq(returndatasize(), 0x20), eq(mload(0), 1)))
            }
        }
    }
}
