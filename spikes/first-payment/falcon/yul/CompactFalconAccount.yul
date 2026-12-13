// Compact Qrypt Falcon account for EIP-8141 frame transactions (Nethermind af50ed1917, the Daisugi opcode set).
//
// Spike template, rendered by nethermind/compact.ts into two objects:
//   inline  The account itself. Its runtime ends with the 32-byte key commitment, which the
//           initcode copies along: initcode = INIT || keccak256(nttKey). Nothing is stored at creation.
//   impl    Shared logic behind a 77-byte delegating proxy that carries the commitment
//           in the same place: the last 32 bytes of the code at ADDRESS.
//
// The Falcon public key is not stored. A VERIFY frame carries the 1024-byte NTT-domain key as its frame data
// (a witness), and the account checks keccak256(witness) against the current commitment: storage slot 0 when
// set by rotateKeyCommitment, otherwise the commitment fixed at creation. Verification is a STATICCALL to a
// pinned verifier whose address is a PUSH20 in this code, so no storage selects it.
//
// Frame opcodes, all through verbatim (first argument on top of the stack):
//   0xaa APPROVE(offset, length, scope)  0xb0 TXPARAM(index)  0xb3 FRAMEPARAM(frameIndex, param)
//   0xb4 SIGPARAM(sigIndex, param)       0xb5 SIGDATACOPY(memOffset, dataOffset, length, sigIndex)
object "QryptCompactFalconAccount" {
    code {
        // Copy the runtime and everything appended after it (the commitment), and return it as the code.
        let size := sub(codesize(), dataoffset("runtime"))
        codecopy(0, dataoffset("runtime"), size)
        return(0, size)
    }
    object "runtime" {
        code {
            if eq(caller(), 0xaa) {
                // VERIFY: witness key in frame data, signature 0 is the 1064-byte Falcon signature over the sig hash.
                if iszero(eq(calldatasize(), 1024)) { revert(0, 0) }
                calldatacopy(0x84, 0, 1024)
                if iszero(eq(keccak256(0x84, 1024), currentCommitment())) { revert(0, 0) }
                if iszero(eq(verbatim_2i_1o(hex"b4", 0, 3), 1064)) { revert(0, 0) }
                mstore(0x24, verbatim_1i_1o(hex"b0", 8))
                verbatim_4i_0o(hex"b5", 0x4a4, 0, 1064, 0)
                if iszero(callVerifier()) { revert(0, 0) }
                // Approve exactly the scope this frame's flags allow: 3 self-pays, 2 leaves payment to a sponsor.
                verbatim_3i_0o(hex"aa", 0, 0, verbatim_2i_1o(hex"b3", verbatim_1i_1o(hex"b0", 0x0a), 6))
            }

            if iszero(calldatasize()) { stop() }

            switch shr(224, calldataload(0))
            // isValidSignature(bytes32 hash, bytes signature), signature = falconSig(1064) || nttKey(1024)
            case 0x1626ba7e {
                if iszero(eq(calldataload(0x24), 64)) { revert(0, 0) }
                let sigAt := add(4, calldataload(0x24))
                let result := 0xffffffff
                if and(eq(calldataload(sigAt), 2088), iszero(lt(calldatasize(), 2188))) {
                    calldatacopy(0x84, add(sigAt, 1096), 1024)
                    if eq(keccak256(0x84, 1024), currentCommitment()) {
                        mstore(0x24, calldataload(4))
                        calldatacopy(0x4a4, add(sigAt, 32), 1064)
                        if callVerifier() { result := 0x1626ba7e }
                    }
                }
                mstore(0, shl(224, result))
                return(0, 32)
            }
            // rotateKeyCommitment(bytes32 newCommitment), only from the account itself (a SENDER frame)
            case 0x7b638d66 {
                if iszero(eq(caller(), address())) { revert(0, 0) }
                if iszero(eq(calldatasize(), 36)) { revert(0, 0) }
                let next := calldataload(4)
                if iszero(next) { revert(0, 0) }
                let previous := currentCommitment()
                sstore(0, next)
                // KeyCommitmentRotated(bytes32 indexed previous, bytes32 indexed next)
                log3(0, 0, 0x4643868cc43a9fd35082ecc77d2dc2e6f918e99b5914e8ce3783855a57be2a86, previous, next)
                stop()
            }
            // keyCommitment()
            case 0x7d576ed1 {
                mstore(0, currentCommitment())
                return(0, 32)
            }
            // verifier()
            case 0x2b7ac3f3 {
                mstore(0, __VERIFIER__)
                return(0, 32)
            }
            default { revert(0, 0) }

            function currentCommitment() -> c {
                c := sload(0)
                if iszero(c) {
                    __LOAD_INITIAL_COMMITMENT__
                    c := mload(0x920)
                }
            }

            // Expects the digest at 0x24, the key at 0x84 and the signature at 0x4a4; lays out
            // verify(bytes pubkey, bytes32 digest, bytes sig) around them and checks the verifier's magic value.
            function callVerifier() -> ok {
                mstore(0x00, shl(224, 0x024ad318))
                mstore(0x04, 0x60)
                mstore(0x44, 0x480)
                mstore(0x64, 1024)
                mstore(0x484, 1064)
                mstore(0x8cc, 0)
                mstore(0x900, 0)
                let success := staticcall(gas(), __VERIFIER__, 0, 0x8e4, 0x900, 0x20)
                ok := and(success, and(eq(returndatasize(), 0x20), eq(shr(224, mload(0x900)), 0x024ad318)))
            }
        }
    }
}
