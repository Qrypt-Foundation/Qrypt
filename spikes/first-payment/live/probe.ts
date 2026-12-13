import assert from "node:assert/strict"
import { concat, encodeAbiParameters, keccak256, toHex, type Hex } from "viem"
import { sigHash } from "@qpay/frametx"
import { load } from "./local.ts"
import { offline } from "./offline.ts"
import { profiles } from "./profile.ts"
import { payment } from "./payment.ts"
import { head, rpc } from "./network.ts"

const tip = await head()
for (const profile of profiles) {
  const lean = profile === "lean"
  const w = await load(profile)
  const to = await load(lean ? "falcon" : "lean")
  const signed = await offline(profile, 0n, 7n, 1_000_000n, true)
  const tx = payment(w, to.address, 0n, 7n, 1_000_000n)
  tx.chainId = 31337n // probe signatures cannot authorize Daisugi payments
  assert.equal(signed.digest, sigHash(tx))
  const call = (digest: Hex) =>
    rpc(
      "eth_call",
      {
        to: lean ? "0x6965c62ad830067492f1b5528aaef376a4ac4f76" : "0x1a6b5134731c8412c47ac88eff29a9937a9c269a",
        data: concat([
          lean ? "0xde12c640" : "0x024ad318",
          encodeAbiParameters(
            [{ type: lean ? "bytes32" : "bytes" }, { type: "bytes32" }, { type: "bytes" }],
            [w.pk, digest, signed.signature],
          ),
        ]),
      },
      tip.number,
    )
  assert.equal(await call(signed.digest), lean ? toHex(1, { size: 32 }) : "0x024ad318" + "00".repeat(28))
  assert.equal(
    await call(keccak256(signed.digest)),
    lean ? toHex(0, { size: 32 }) : "0xffffffff" + "00".repeat(28),
  )
  console.log(Number(tip.number), profile, "valid and changed digest checks passed")
}
