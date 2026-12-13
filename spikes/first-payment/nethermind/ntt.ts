import { bytesToHex, type Hex } from "viem"

// Falcon-512 reference transform for public coefficients only. Same packed order as FalconKeyConverter.
export function ntt(input: Uint8Array): Hex {
  if (input.length !== 1024) throw Error("Expected 1024-byte public key")
  const at = (index: number) => 32 * (index >> 4) + 30 - 2 * (index & 15)
  const a = Array.from({ length: 512 }, (_, i) => input[at(i)] * 256 + input[at(i) + 1])
  const q = 12289
  for (let m = 1; m < 512; m *= 2) {
    const width = 256 / m
    for (let i = 0; i < m; i++) {
      let w = 1
      // Raise the primitive 1024th root to bit-reversed (m+i).
      for (let k = 0; k < 9; k++) w = w * w % q * (((m+i) >> k) & 1 ? 49 : 1) % q
      for (let j = i * 2 * width; j < (i * 2 + 1) * width; j++) {
        const v = a[j + width] * w % q
        a[j + width] = (a[j] + q - v) % q
        a[j] = (a[j] + v) % q
      }
    }
  }
  const out = new Uint8Array(1024)
  a.forEach((x, i) => { out[at(i)] = x >> 8; out[at(i) + 1] = x & 255 })
  return bytesToHex(out)
}
