import assert from "node:assert/strict"
import { sigHash } from "@qpay/frametx"
import { hexToBytes } from "viem"
import { verify } from "../lean/src/leansphincs.ts"
import { load } from "./local.ts"
import { offline } from "./offline.ts"
import { identity, profiles } from "./profile.ts"
import { payment } from "./payment.ts"
for (const profile of profiles) {
  const w = await load(profile)
  const to = await load(profile === "lean" ? "falcon" : "lean")
  const result = await offline(profile, 0n, 7n, 1_000_000n, true)
  assert.deepEqual(identity(w), result.from)
  assert.deepEqual(identity(to), result.to)
  const tx = payment(w, to.address, 0n, 7n, 1_000_000n)
  tx.chainId = 31337n
  assert.equal(result.digest, sigHash(tx))
  assert.equal(result.signature.length, tx.signatures[0].signature.length)
  if (profile === "lean") assert(verify(hexToBytes(w.pk), hexToBytes(result.digest), hexToBytes(result.signature)))
  assert.equal(payment(w, to.address, 1n, 7n, 1_000_000n).frames.length, 2)
  assert.throws(() => payment(w, to.address, 0n, 7n, 10n ** 12n))
  console.log(profile, w.address, "offline restore, tamper, digest, signing and fee cap OK")
}
