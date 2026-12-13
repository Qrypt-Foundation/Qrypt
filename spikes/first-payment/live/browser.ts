import { restore, identity, type Profile, type seal } from "./profile.ts"
import { hexToBytes, toHex } from "viem"
import { payment } from "./payment.ts"
import { sigHash } from "@qpay/frametx"

export async function check(input: {
  files: Record<Profile, string>
  key: number[]
  profile: Profile
  nonce: string
  base: string
  tip: string
  probe: boolean
}) {
  const key = await crypto.subtle.importKey("raw", new Uint8Array(input.key), "AES-GCM", false, ["decrypt"])
  const open = (profile: Profile) => restore(JSON.parse(input.files[profile]), key)
  const tampered: Awaited<ReturnType<typeof seal>> = JSON.parse(input.files[input.profile])
  tampered.meta.version++
  try {
    await restore(tampered, key)
    throw Error("Accepted altered backup")
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "OperationError")) throw e
  }
  const w = await open(input.profile)
  const to = await open(input.profile === "lean" ? "falcon" : "lean")
  const tx = payment(w, to.address, BigInt(input.nonce), BigInt(input.base), BigInt(input.tip))
  if (input.probe) tx.chainId = 31337n
  return {
    from: identity(w),
    to: identity(to),
    digest: sigHash(tx),
    signature: toHex(w.signer.sign(hexToBytes(sigHash(tx)))),
  }
}
