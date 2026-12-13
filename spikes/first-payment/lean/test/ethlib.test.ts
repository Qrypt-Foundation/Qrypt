import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { keyGen, sign, verify } from "../src/leansphincs.ts"

// Use only the literal bytes, nulls and booleans in the pinned EthLib fixtures.
const vectors = new URL("../vectors/ethlib/", import.meta.url)
const manifest = readFileSync(new URL("SHA256SUMS", vectors), "utf8")
const cases = [...manifest.matchAll(/^([a-f0-9]{64})  ([a-z0-9_/]+\/data\.yaml)$/gm)]
assert.equal(cases.length, 35)
for (const [, digest, path] of cases) {
  test(path.split("/")[1], () => {
    const yaml = readFileSync(new URL(path, vectors), "utf8")
    assert.equal(createHash("sha256").update(yaml).digest("hex"), digest)
    function bytes(field: string) {
      const match = yaml.match(new RegExp(`^ *${field}: '0x([0-9a-f]*)'$`, "m"))
      assert(match, `Missing ${field}`)
      return Uint8Array.from(Buffer.from(match[1], "hex"))
    }
    const expected = yaml.match(/^output: (.+)$/m)![1]
    if (path.startsWith("verify/")) {
      const result = verify(bytes("public_key"), bytes("message"), bytes("signature"))
      assert.equal(result, JSON.parse(expected))
    } else {
      const run = () => path.startsWith("key_gen/") ? keyGen(bytes("seed")) : sign(bytes("seed"), bytes("message"))
      if (expected === "null") assert.throws(run, RangeError)
      else assert.deepEqual(run(), bytes("output"))
    }
  })
}
