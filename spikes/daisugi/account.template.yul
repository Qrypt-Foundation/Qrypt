object "FalconFrameAccount" {
    code {
        let size := datasize("runtime")
        datacopy(0, dataoffset("runtime"), size)
        return(0, size)
    }
    object "runtime" {
        code {
            if iszero(eq(caller(), 0xaa)) { stop() }
            if iszero(eq(verbatim_2i_1o(hex"b4", 0, 3), 1064)) { revert(0, 0) }
            mstore(0x00, shl(224, 0x024ad318))
            mstore(0x04, 0x60)
            mstore(0x24, verbatim_1i_1o(hex"b0", 8))
            mstore(0x44, 0x480)
            mstore(0x64, 1024)
            datacopy(0x84, dataoffset("pk"), 1024)
            mstore(0x484, 1064)
            verbatim_4i_0o(hex"b5", 0x4a4, 0, 1064, 0)
            if iszero(staticcall(gas(), __VERIFIER__, 0, 0x8e4, 0, 0x20)) { revert(0, 0) }
            if iszero(eq(shr(224, mload(0)), 0x024ad318)) { revert(0, 0) }
            verbatim_3i_0o(hex"aa", 0, 0, 3)
        }
        data "pk" hex"__PK__"
    }
}
