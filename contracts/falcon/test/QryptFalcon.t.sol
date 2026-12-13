// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {Test} from "forge-std/Test.sol";
import {QryptFalconVerifier} from "../src/QryptFalconVerifier.sol";
import {FalconKeyConverter} from "../src/FalconKeyConverter.sol";

interface IQryptAccount {
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4);
    function rotateKey(bytes calldata newNttPubkey) external;
    function setVerifier(address verifier) external;
    function falconPubkey() external view returns (bytes memory);
    function verifier() external view returns (address);
}

contract QryptFalconTest is Test {
    bytes4 internal constant MAGIC = 0x024ad318;
    bytes4 internal constant FAIL = 0xffffffff;

    QryptFalconVerifier internal v;
    bytes internal pubkey;
    bytes32[] internal hashes;
    bytes[] internal sigs;

    function setUp() public {
        v = new QryptFalconVerifier();
        string memory json = vm.readFile("test/fixtures/keccak_vectors.json");
        pubkey = new FalconKeyConverter().toNttKey(vm.parseJsonBytes(json, ".pubkeyCoeffs"));
        for (uint256 i = 0; vm.keyExistsJson(json, string.concat(".vectors[", vm.toString(i), "]")); i++) {
            string memory p = string.concat(".vectors[", vm.toString(i), "]");
            hashes.push(vm.parseJsonBytes32(json, string.concat(p, ".hash")));
            sigs.push(vm.parseJsonBytes(json, string.concat(p, ".signature")));
        }
    }

    function test_acceptsWalletSignatures() public view {
        assertEq(sigs.length, 4);
        for (uint256 i = 0; i < sigs.length; i++) {
            assertEq(v.verify(pubkey, hashes[i], sigs[i]), MAGIC, "valid signature accepted");
        }
    }

    function test_rejectsTampering() public view {
        bytes memory s = bytes.concat(sigs[0]);
        s[5] ^= 0x01;
        assertEq(v.verify(pubkey, hashes[0], s), FAIL, "flipped salt rejected");
        s = bytes.concat(sigs[0]);
        s[500] ^= 0x01;
        assertEq(v.verify(pubkey, hashes[0], s), FAIL, "flipped s2 rejected");
        assertEq(v.verify(pubkey, keccak256("other"), sigs[0]), FAIL, "wrong digest rejected");
        assertEq(v.verify(pubkey, hashes[0], sigs[1]), FAIL, "signature for another digest rejected");
        assertEq(v.verify(pubkey, hashes[0], new bytes(1063)), FAIL, "short signature rejected");
    }

    function test_verifyGasFitsDaisugiCap() public {
        bytes memory k = pubkey;
        bytes memory s = sigs[0];
        bytes32 h = hashes[0];
        uint256 g = gasleft();
        v.verify(k, h, s);
        uint256 used = g - gasleft();
        emit log_named_uint("verify gas", used);
        assertLt(used, 320_000, "verify stays well under the 500k VERIFY cap");
    }

    function _deployAccount(address verifier_, bytes memory key) internal returns (IQryptAccount a) {
        bytes memory code = vm.parseJsonBytes(vm.readFile("../out/QryptAccount.yul/QryptAccount.json"), ".bytecode.object");
        bytes memory init = bytes.concat(code, bytes32(uint256(uint160(verifier_))), key);
        assembly {
            a := create(0, add(init, 32), mload(init))
        }
        require(address(a) != address(0), "deploy failed");
    }

    function test_accountStoresKeyAndChecksErc1271() public {
        IQryptAccount a = _deployAccount(address(v), pubkey);
        assertEq(a.falconPubkey(), pubkey, "key stored");
        assertEq(a.verifier(), address(v), "verifier stored");
        assertEq(a.isValidSignature(hashes[2], sigs[2]), bytes4(0x1626ba7e), "ERC-1271 accepts a valid signature");
        assertEq(a.isValidSignature(hashes[2], sigs[3]), FAIL, "ERC-1271 rejects a mismatched signature");
        assertEq(a.isValidSignature(hashes[2], new bytes(10)), FAIL, "ERC-1271 rejects a malformed signature");
    }

    function test_accountAdminIsSelfOnly() public {
        IQryptAccount a = _deployAccount(address(v), pubkey);
        bytes memory other = new bytes(1024);
        other[7] = 0x01;
        vm.expectRevert();
        a.rotateKey(other);
        vm.expectRevert();
        a.setVerifier(address(1));

        vm.prank(address(a));
        a.rotateKey(other);
        assertEq(a.falconPubkey(), other, "self can rotate the key");
        assertEq(a.isValidSignature(hashes[0], sigs[0]), FAIL, "old key no longer verifies");

        vm.prank(address(a));
        a.setVerifier(address(0xbeef));
        assertEq(a.verifier(), address(0xbeef), "self can swap the verifier");
    }

    function test_accountAcceptsEth() public {
        IQryptAccount a = _deployAccount(address(v), pubkey);
        (bool ok,) = address(a).call{value: 1 ether}("");
        assertTrue(ok, "plain ETH transfer accepted");
        assertEq(address(a).balance, 1 ether);
    }
}
