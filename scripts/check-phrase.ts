// The recovery phrase derivation against lean-sphincs wallet/key-derivation.md (PR #117, 6d62508f2): BIP-39 seed, the
// SLIP-0010 style master and child nodes, and the document's seeds S, with and without a passphrase. Runs in Node.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  SCHEME,
  bip39Seed,
  checkedPhrase,
  childNode,
  entropyToPhrase,
  generatePhrase,
  isValidPhrase,
  masterNode,
  pathOf,
  phraseDeriver,
  phraseToEntropy,
  seedAt,
  seedFromEntropy,
} from "../app/src/lib/hegota/phrase.ts"

const ABANDON = [...Array(23).fill("abandon"), "art"].join(" ")
const GLORY =
  "glory promote mansion idle axis finger extra february uncover one trip resource lawn turtle enact monster seven myth punch hobby comfort wild raise skin"
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex")

test("the scheme number is the CRC-32 of leanSPHINCS, and the path has five hardened levels", () => {
  assert.equal(SCHEME, 1272979177)
  assert.deepEqual(pathOf(0, 0), [44, SCHEME, 0, 0, 0])
  assert.deepEqual(
    pathOf(0, 0).map((n) => (0x80000000 + n).toString(16).toUpperCase().padStart(8, "0")),
    ["8000002C", "CBE01EE9", "80000000", "80000000", "80000000"]
  )
  assert.throws(() => pathOf(0x80000000, 0))
  assert.throws(() => pathOf(0, -1))
  assert.throws(() => pathOf(1.5, 0))
})

test("vector 1: abandon x23 art, no passphrase", async () => {
  const B = await bip39Seed(ABANDON)
  assert.equal(
    hex(B),
    "408b285c123836004f4b8842c89324c1f01382450c0d439af345ba7fc49acf70" +
      "5489c6fc77dbd4e3dc1dd8cc6bc9f043db8ada1e243c4a0eafb290d399480840"
  )
  const root = masterNode(B)
  assert.equal(hex(root.k), "cee7c02f5bdd4a5f03c93b17fdaa082711675caeacedf9cc602d062caa81aec8")
  assert.equal(hex(root.c), "52e65ac205e56972687a683a2c44104217f87ca8bd1314c98453bdfdf07782e7")
  const steps = pathOf(0, 0).reduce<ReturnType<typeof masterNode>[]>(
    (nodes, index) => [...nodes, childNode(nodes[nodes.length - 1], index)],
    [root]
  )
  assert.deepEqual(
    steps.slice(1).map((n) => hex(n.k)),
    [
      "8dad7a730b610b01345a880a680dd8091dad9a5c6818d28a41d66afbe66c6c40",
      "b1a10d89e664baa2b1be25a60f244999301ead2fdee9006e38956551da5f57d1",
      "80669c3442812c0224da4cd506e5f896e6f1a704f04cdf3841704810bbba3ed7",
      "8b938bf88f72f20d4e20548512a89479b26804022a6b87b3758cce39bbb694db",
      "ad9076460962590fbd4e39a37898910797be2eec6f54bbb63e0e3ade003e9b31",
    ]
  )
  assert.equal(hex(seedAt(B, 0, 0)), "ad9076460962590fbd4e39a37898910797be2eec6f54bbb63e0e3ade003e9b31")
  assert.equal(hex(seedAt(B, 1, 0)), "d3ff20db0ed8319c0eaa183ec5169744c8424efc875833f4313415ff9cc830cc")
  assert.equal(hex(seedAt(B, 0, 1)), "24d62e53ffc5d114eb1e59cba841cb93432db4b6ba1bb31b0074367e138dd54f")
})

test("vector 2: the TREZOR passphrase", async () => {
  const B = await bip39Seed(ABANDON, "TREZOR")
  assert.equal(
    hex(B),
    "bda85446c68413707090a52022edd26a1c9462295029f2e60cd7c4f2bbd30971" +
      "70af7a4d73245cafa9c3cca8d561a7c3de6f5d4a10be8ed2a5e608d68f92fcc8"
  )
  assert.equal(hex(seedAt(B, 0, 0)), "96ebd446be37f3131aad58b8ff136d0b759ad3cbc4bb4b21b0ab5d066c9545e7")
})

test("vector 3: another phrase, no passphrase", async () => {
  const B = await bip39Seed(GLORY)
  assert.equal(hex(seedAt(B, 0, 0)), "5a7ecca605dd48c236fd92467a693b12faa2914f8a649392cedd7db27b0306a5")
})

test("the entropy round trip and the wallet-facing deriver agree with the vectors", async () => {
  const entropy = phraseToEntropy(ABANDON)
  assert.equal(hex(entropy), "00".repeat(31) + "00")
  assert.equal(entropyToPhrase(entropy), ABANDON)
  assert.equal(hex(await seedFromEntropy(entropy, 0, 0)), "ad9076460962590fbd4e39a37898910797be2eec6f54bbb63e0e3ade003e9b31")
  const d = await phraseDeriver(phraseToEntropy(GLORY))
  assert.equal(d.at(0, 0), "0x5a7ecca605dd48c236fd92467a693b12faa2914f8a649392cedd7db27b0306a5")
  assert.notEqual(d.at(1, 0), d.at(0, 0))
  assert.notEqual(d.at(0, 1), d.at(0, 0))
  d.wipe()
})

test("only 24 valid words are accepted", async () => {
  assert(isValidPhrase(ABANDON))
  assert(isValidPhrase("  " + ABANDON.toUpperCase().replace(/ /g, "\n") + " "), "case and whitespace do not matter")
  for (const n of [12, 15, 18, 21, 23, 25]) {
    const short = Array(n).fill("abandon").join(" ")
    assert(!isValidPhrase(short), n + " words refused")
    assert.throws(() => checkedPhrase(short), /24 words/)
    await assert.rejects(bip39Seed(short))
  }
  // Right length, wrong checksum, and a word outside the list.
  assert(!isValidPhrase(Array(24).fill("abandon").join(" ")))
  assert(!isValidPhrase(ABANDON.replace("art", "arts")))
  assert.throws(() => checkedPhrase(Array(24).fill("abandon").join(" ")), /not a valid/)
})

test("a generated phrase has 24 words, a valid checksum and round-trips through its entropy", () => {
  const a = generatePhrase()
  const b = generatePhrase()
  assert.equal(a.split(" ").length, 24)
  assert(isValidPhrase(a))
  assert.notEqual(a, b)
  assert.equal(entropyToPhrase(phraseToEntropy(a)), a)
})
