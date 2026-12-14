/**
 * SHAKE256 (FIPS 202) in plain TypeScript, so the Hegotá scheme runs in a browser or Web Worker as well as Node.
 * Keccak-f[1600] over 25 lanes, each held as two 32-bit halves. One-shot only: absorb all input, squeeze `length`
 * bytes. TEST CODE: not constant time, no streaming, no zeroization of the internal state.
 */
const RATE = 136; // 1088-bit rate for SHAKE256.

// Round constants as [lo, hi] pairs.
const RC = [
  0x00000001, 0x00000000, 0x00008082, 0x00000000, 0x0000808a, 0x80000000, 0x80008000, 0x80000000,
  0x0000808b, 0x00000000, 0x80000001, 0x00000000, 0x80008081, 0x80000000, 0x00008009, 0x80000000,
  0x0000008a, 0x00000000, 0x00000088, 0x00000000, 0x80008009, 0x00000000, 0x8000000a, 0x00000000,
  0x8000808b, 0x00000000, 0x0000008b, 0x80000000, 0x00008089, 0x80000000, 0x00008003, 0x80000000,
  0x00008002, 0x80000000, 0x00000080, 0x80000000, 0x0000800a, 0x00000000, 0x8000000a, 0x80000000,
  0x80008081, 0x80000000, 0x00008080, 0x80000000, 0x80000001, 0x00000000, 0x80008008, 0x80000000,
];

// Rotation offset of lane x + 5y.
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];

function keccakF(s: Uint32Array) {
  const c = new Uint32Array(10);
  const b = new Uint32Array(50);
  for (let round = 0; round < 24; round++) {
    // θ
    for (let x = 0; x < 5; x++) {
      c[2 * x] = s[2 * x] ^ s[2 * x + 10] ^ s[2 * x + 20] ^ s[2 * x + 30] ^ s[2 * x + 40];
      c[2 * x + 1] = s[2 * x + 1] ^ s[2 * x + 11] ^ s[2 * x + 21] ^ s[2 * x + 31] ^ s[2 * x + 41];
    }
    for (let x = 0; x < 5; x++) {
      const nx = (x + 1) % 5, px = (x + 4) % 5;
      const lo = c[2 * px] ^ ((c[2 * nx] << 1) | (c[2 * nx + 1] >>> 31));
      const hi = c[2 * px + 1] ^ ((c[2 * nx + 1] << 1) | (c[2 * nx] >>> 31));
      for (let y = 0; y < 25; y += 5) {
        s[2 * (x + y)] ^= lo;
        s[2 * (x + y) + 1] ^= hi;
      }
    }
    // ρ and π: lane (x, y) moves to (y, 2x + 3y) after rotating left by ROT.
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        const from = x + 5 * y, to = y + 5 * ((2 * x + 3 * y) % 5);
        const lo = s[2 * from], hi = s[2 * from + 1];
        const r = ROT[from];
        if (r === 0) {
          b[2 * to] = lo;
          b[2 * to + 1] = hi;
        } else if (r < 32) {
          b[2 * to] = (lo << r) | (hi >>> (32 - r));
          b[2 * to + 1] = (hi << r) | (lo >>> (32 - r));
        } else if (r === 32) {
          b[2 * to] = hi;
          b[2 * to + 1] = lo;
        } else {
          b[2 * to] = (hi << (r - 32)) | (lo >>> (64 - r));
          b[2 * to + 1] = (lo << (r - 32)) | (hi >>> (64 - r));
        }
      }
    }
    // χ
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x++) {
        const i = 2 * (x + y), j = 2 * (((x + 1) % 5) + y), k = 2 * (((x + 2) % 5) + y);
        s[i] = b[i] ^ (~b[j] & b[k]);
        s[i + 1] = b[i + 1] ^ (~b[j + 1] & b[k + 1]);
      }
    }
    // ι
    s[0] ^= RC[2 * round];
    s[1] ^= RC[2 * round + 1];
  }
}

/** XOR `block` (at most RATE bytes) into the little-endian lanes of `s`. */
function absorb(s: Uint32Array, block: Uint8Array) {
  for (let i = 0; i < block.length; i++) s[i >> 2] ^= block[i] << (8 * (i & 3));
}

export function shake256(data: Uint8Array, length: number): Uint8Array {
  if (!Number.isSafeInteger(length) || length < 0) throw RangeError("length");
  const s = new Uint32Array(50);
  let at = 0;
  for (; at + RATE <= data.length; at += RATE) {
    absorb(s, data.subarray(at, at + RATE));
    keccakF(s);
  }
  const last = new Uint8Array(RATE);
  last.set(data.subarray(at));
  last[data.length - at] ^= 0x1f;
  last[RATE - 1] ^= 0x80;
  absorb(s, last);
  keccakF(s);
  const out = new Uint8Array(length);
  for (let o = 0; o < length; o += RATE) {
    if (o) keccakF(s);
    for (let i = 0; i < RATE && o + i < length; i++) out[o + i] = s[i >> 2] >>> (8 * (i & 3));
  }
  return out;
}
