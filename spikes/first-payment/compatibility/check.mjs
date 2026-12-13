// Public fixtures only. Run both Solidity verifiers in a disposable Foundry project.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import assert from "node:assert/strict"
import { keccak256 } from "viem"

const revision = "a6d1db60a25539857124079b45ddc0c08d9fca65"
const files = {
  "foundry.toml": "ee81c574b1cf3aafa8f16fab0129e064d2eb013609d78b27803934e82db0eb47",
  "src/LeanSphincs.sol": "f12b0f0beafafae0b6d71f5877da4e96ccd5dbb5e083c8f817e3e257221bf50e",
  "test/LeanSphincs.t.sol": "7345772d30cc6b919e569d17d7301d69bc52ee5c8cff52fb411906f5a24dd9de",
}
const local = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8")
const old = JSON.parse(local("nethermind/historical.json")).contracts["0x6965c62ad830067492f1b5528aaef376a4ac4f76"]
assert.equal(keccak256(old), "0xcb1899cf8beccc7a966a04de3bdff0f24a4b32d6368fcfbb8c4d139b10b17aa9")
const known = local("lean/vectors/ethlib/verify/verify_valid_known_answer/data.yaml")
const field = (name) => known.match(new RegExp(name + ": '0x([a-f0-9]+)'"))[1]
const dir = mkdtempSync(join(tmpdir(), "qrypt-profiles-"))
try {
  mkdirSync(join(dir, "src"))
  mkdirSync(join(dir, "test"))
  for (const [path, digest] of Object.entries(files)) {
    const bytes = execFileSync("curl", [
      "-fsSL",
      "--retry",
      "2",
      "--max-time",
      "60",
      "https://raw.githubusercontent.com/ethereum/lean-sphincs/" + revision + "/evm/" + path,
    ])
    assert.equal(createHash("sha256").update(bytes).digest("hex"), digest, path)
    writeFileSync(join(dir, path), bytes)
  }
  const vectors = readFileSync(join(dir, "test/LeanSphincs.t.sol"), "utf8")
  const [, p, root, m0, m1, sig] = vectors.match(
    /check\("python_key0_0", (0x\w+), (0x\w+), (0x\w+), (0x\w+),\s+hex"([a-f0-9]+)"\);/,
  )
  assert.equal(sig.length, 5646 * 2)
  assert.equal(field("signature").length, 7740 * 2)
  writeFileSync(
    join(dir, "test/Profiles.t.sol"),
    `// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;
import {LeanSphincs} from "../src/LeanSphincs.sol";
interface Vm { function etch(address target, bytes calldata code) external; }
contract ProfilesTest {
    function testProfiles() public {
        address old = address(0x123456);
        Vm(address(uint160(uint256(keccak256("hevm cheat code"))))).etch(old, hex"${old.slice(2)}");
        LeanSphincs next = new LeanSphincs();
        bytes memory a = hex"${field("signature")}";
        bytes memory b = hex"${sig}";
        bytes memory oldCall = abi.encodeWithSelector(bytes4(0xde12c640),bytes32(0x${field("public_key")}),bytes32(0x${field("message")}),a);
        bytes memory newCall = abi.encodeCall(next.verify,(${p},${root},${m0},${m1},b));
        (bool ok, bytes memory out) = old.staticcall(oldCall);
        require(ok && abi.decode(out,(bool)), "Daisugi control");
        (ok,out) = address(next).staticcall(newCall);
        require(ok && abi.decode(out,(bool)), "upstream control");
        (ok,) = old.staticcall(newCall);
        require(!ok, "Daisugi accepted upstream ABI");
        (ok,) = address(next).staticcall(oldCall);
        require(!ok, "upstream accepted Daisugi ABI");
        require(!next.verify(${p},${root},${m0},${m1},a), "upstream accepted Daisugi signature");
        (ok,out) = old.staticcall(abi.encodeWithSelector(bytes4(0xde12c640),bytes32(0x${field("public_key")}),bytes32(0x${field("message")}),b));
        require(!ok && keccak256(out)==keccak256(abi.encodeWithSelector(bytes4(0x2c33b568),uint256(5646))), "expected Daisugi length error");
    }
}
`,
  )
  execFileSync("forge", ["test", "--match-contract", "ProfilesTest"], { cwd: dir, stdio: "inherit" })
} finally {
  rmSync(dir, { recursive: true, force: true })
}
