// Offline Falcon-512 checks for the agile account, matching contracts/falcon/src/QryptFalconVerifier.sol: the
// NTT-domain key in ZKNOX's compact layout, salt(40) || compact(s2) signatures and a keccak256 counter-mode
// hash-to-point. Verification only. No key generation or signing.
import { bytesToHex, concat, hexToBytes, isHex, keccak256, size, type Hex } from "viem"

const N = 512
const Q = 12289
const SALT = 40
const BOUND = 34034726
export const FALCON_KEY_BYTES = 1024
export const FALCON_SIG_BYTES = SALT + 1024

// Coefficient i lives at this byte offset in the 1024-byte compact layout.
const at = (i: number) => 32 * (i >> 4) + 30 - 2 * (i & 15)
const unpack = (b: Uint8Array) => Array.from({ length: N }, (_, i) => b[at(i)] * 256 + b[at(i) + 1])
function pack(a: number[]) {
  const out = new Uint8Array(FALCON_KEY_BYTES)
  a.forEach((x, i) => {
    out[at(i)] = x >> 8
    out[at(i) + 1] = x & 255
  })
  return out
}

const pow = (b: number, e: number) => {
  let r = 1
  for (b %= Q; e; e >>= 1, b = (b * b) % Q) if (e & 1) r = (r * b) % Q
  return r
}
// 49 is a primitive 1024th root of unity mod q. Stage roots are its bit-reversed powers, as in FalconKeyConverter.
const rev9 = (x: number) => parseInt(x.toString(2).padStart(9, "0").split("").reverse().join(""), 2)
const ROOTS = Array.from({ length: N }, (_, k) => pow(49, rev9(k)))
const INV_ROOTS = ROOTS.map((w) => pow(w, Q - 2))
const INV_N = pow(N, Q - 2)

function forward(input: number[]) {
  const a = input.slice()
  for (let m = 1; m < N; m *= 2) {
    const width = N / 2 / m
    for (let i = 0; i < m; i++) {
      const w = ROOTS[m + i]
      for (let j = i * 2 * width; j < (i * 2 + 1) * width; j++) {
        const v = (a[j + width] * w) % Q
        a[j + width] = (a[j] + Q - v) % Q
        a[j] = (a[j] + v) % Q
      }
    }
  }
  return a
}

function inverse(input: number[]) {
  const a = input.slice()
  for (let m = N / 2; m >= 1; m /= 2) {
    const width = N / 2 / m
    for (let i = 0; i < m; i++) {
      const w = INV_ROOTS[m + i]
      for (let j = i * 2 * width; j < (i * 2 + 1) * width; j++) {
        const x = a[j]
        const y = a[j + width]
        a[j] = (x + y) % Q
        a[j + width] = (((x + Q - y) % Q) * w) % Q
      }
    }
  }
  return a.map((x) => (x * INV_N) % Q)
}

function coefficients(b: Uint8Array) {
  const a = unpack(b)
  if (a.some((x) => x >= Q)) throw Error("Falcon coefficient out of range.")
  return a
}

/** Coefficient-domain key (FalconSigner.publicKeyCoeffs) to the NTT-domain key the account commits to. */
export function nttKey(coefficientKey: Uint8Array): Hex {
  if (coefficientKey.length !== FALCON_KEY_BYTES) throw Error("Expected a 1024-byte Falcon coefficient key.")
  return bytesToHex(pack(forward(coefficients(coefficientKey))))
}

/** The inverse of `nttKey`. */
export function coefficientKey(key: Hex): Uint8Array {
  return pack(inverse(coefficients(hexToBytes(checkKey(key)))))
}

function checkKey(key: Hex) {
  if (!isHex(key) || size(key) !== FALCON_KEY_BYTES) throw Error("Expected a 1024-byte NTT-domain Falcon key.")
  return key
}

export const falconCommitment = (key: Hex): Hex => keccak256(checkKey(key).toLowerCase() as Hex)

function hashToPoint(salt: Uint8Array, digest: Hex) {
  const ext = new Uint8Array(40)
  ext.set(hexToBytes(keccak256(concat([bytesToHex(salt), digest]))))
  const view = new DataView(ext.buffer)
  const c: number[] = []
  for (let ctr = 0n; c.length < N; ctr++) {
    view.setBigUint64(32, ctr)
    const block = hexToBytes(keccak256(ext))
    for (let k = 0; k < 16 && c.length < N; k++) {
      const w = (block[2 * k] << 8) | block[2 * k + 1]
      if (w < 5 * Q) c.push(w % Q)
    }
  }
  return c
}

const centred = (x: number) => (x > (Q - 1) / 2 ? x - Q : x)

/** Whether `signature` verifies for `digest` under the NTT-domain `key`, exactly as the on-chain verifier decides. */
export function verifyFalcon(key: Hex, digest: Hex, signature: Hex): boolean {
  if (!isHex(key) || size(key) !== FALCON_KEY_BYTES || !isHex(signature) || size(signature) !== FALCON_SIG_BYTES) return false
  if (!isHex(digest) || size(digest) !== 32) return false
  const sig = hexToBytes(signature)
  const h = unpack(hexToBytes(key))
  const s2 = unpack(sig.subarray(SALT))
  if (h.some((x) => x >= Q) || s2.some((x) => x >= Q)) return false
  const product = inverse(forward(s2).map((x, i) => (x * h[i]) % Q))
  const c = hashToPoint(sig.subarray(0, SALT), digest)
  let norm = 0
  for (let i = 0; i < N; i++) {
    const s1 = centred((c[i] + Q - product[i]) % Q)
    const t = centred(s2[i])
    norm += s1 * s1 + t * t
  }
  return norm <= BOUND
}
