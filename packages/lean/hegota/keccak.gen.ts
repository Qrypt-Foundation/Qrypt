/**
 * Builds the WebAssembly module that ./wasm.ts signs with, byte by byte and with no toolchain, and embeds it in
 * ./keccak.wasm.ts. `tsx packages/lean/hegota/keccak.gen.ts --write` rewrites that file; the tests rebuild the module and
 * require the same bytes.
 *
 * The module holds Keccak-f[1600] (FIPS 202, section 3.3), a hash chain, and one 64 KiB memory page. It imports nothing.
 *
 *   mem                         the page. Bytes 0 to 191 are the 24 round constants; the caller lays out the rest.
 *   f(state)                    permutes the 200 bytes at `state` in place.
 *   chain(block, start, stop)   scheme.ts's `chain`. The 136 bytes at `block` are P (20) | address (22) | value (20) | padding.
 *                               For j = start to stop - 1 it writes j at byte 41, the last of the address, and replaces the
 *                               value with the first 20 bytes of the block's Keccak-256.
 *
 * Reading order: the encoders below, then `round`, then the two functions. Every instruction is written as its opcode,
 * named as in the WebAssembly core specification. Lanes are i64 locals, so no intermediate state touches memory.
 */
import { writeFileSync } from "node:fs";

type Code = number[];

// Encoders: LEB128 integers, vectors, sections.
const u32 = (n: number): Code => (n < 128 ? [n] : [(n & 127) | 128, ...u32(n >>> 7)]);
/** Signed LEB128. */
const signed = (n: number): Code => (n >= -64 && n < 64 ? [n & 127] : [(n & 127) | 128, ...signed(n >> 7)]);
const vec = (items: Code[]): Code => [...u32(items.length), ...items.flat()];
const section = (id: number, body: Code): Code => [id, ...u32(body.length), ...body];
const text = (s: string): Code => [...u32(s.length), ...new TextEncoder().encode(s)];

// Instructions.
const I32 = 0x7f, I64 = 0x7e, VOID = 0x40;
const BLOCK: Code = [0x02, VOID], LOOP: Code = [0x03, VOID], END: Code = [0x0b];
const br = (depth: number): Code => [0x0c, depth];
const brIf = (depth: number): Code => [0x0d, depth];
const get = (local: number): Code => [0x20, ...u32(local)];
const set = (local: number): Code => [0x21, ...u32(local)];
const i32 = (n: number): Code => [0x41, ...signed(n)];
const i64 = (n: number): Code => [0x42, ...signed(n)];
const I32_LT_U: Code = [0x49], I32_GE_U: Code = [0x4f], I32_ADD: Code = [0x6a];
const AND: Code = [0x83], XOR: Code = [0x85], ROTL: Code = [0x89];
// Memory access: opcode, alignment hint 0 (any address is allowed), offset.
const load64 = (offset: number): Code => [0x29, 0, ...u32(offset)];
const store64 = (offset: number): Code => [0x37, 0, ...u32(offset)];
const store32of64 = (offset: number): Code => [0x3e, 0, ...u32(offset)];
const store8 = (offset: number): Code => [0x3a, 0, ...u32(offset)];

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const each = (n: number, code: (i: number) => Code): Code => range(n).flatMap(code);

/** Round constants, from the degree-8 LFSR of FIPS 202, algorithm 5, as 8 little-endian bytes each. */
function roundConstants(): Code {
  let lfsr = 1;
  return each(24, () => {
    const lane = new Uint8Array(8);
    for (let j = 0; j < 7; j++) {
      const bit = 2 ** j - 1;
      if (lfsr & 1) lane[bit >> 3] |= 1 << (bit & 7);
      lfsr = lfsr & 0x80 ? ((lfsr << 1) ^ 0x171) & 0xff : lfsr << 1;
    }
    return [...lane];
  });
}

/** ρ and π as one cycle: lane PI[t] receives the lane before it in the cycle (lane 1 for t = 0), rotated by RHO[t]. */
const PI: number[] = [], RHO: number[] = [];
for (let t = 0, x = 1, y = 0; t < 24; t++) {
  [x, y] = [y, (2 * x + 3 * y) % 5];
  PI.push(x + 5 * y);
  RHO.push((((t + 1) * (t + 2)) / 2) % 64);
}

/** One round over the 25 lanes in locals A..A+24. C..C+4 and D are scratch; local `rc` points at the round constant. */
function round(A: number, C: number, D: number, rc: number): Code {
  const xorInto = (local: number, value: Code): Code => [...get(local), ...value, ...XOR, ...set(local)];
  const rotl = (local: number, by: number): Code => [...get(local), ...i64(by), ...ROTL];
  // a ^ (~b & c)
  const chi = (a: number, b: number, c: number): Code => [...get(a), ...get(b), ...i64(-1), ...XOR, ...get(c), ...AND, ...XOR];
  return [
    // θ: C[x] is the parity of column x; each lane takes C[x - 1] ^ rotl(C[x + 1], 1).
    ...each(5, (x) => [...get(A + x), ...[5, 10, 15, 20].flatMap((y) => [...get(A + x + y), ...XOR]), ...set(C + x)]),
    ...each(5, (x) => [
      ...get(C + ((x + 4) % 5)), ...rotl(C + ((x + 1) % 5), 1), ...XOR, ...set(D),
      ...each(5, (y) => xorInto(A + x + 5 * y, get(D))),
    ]),
    // ρ and π: D carries the lane that moves next.
    ...get(A + 1), ...set(D),
    ...each(24, (t) => [...get(A + PI[t]), ...set(C), ...rotl(D, RHO[t]), ...set(A + PI[t]), ...get(C), ...set(D)]),
    // χ, row by row. C and C + 1 keep the row's first two lanes, which the last two need after they have changed.
    ...each(5, (y) => {
      const [a, b, c, d, e] = range(5).map((x) => A + x + 5 * y);
      return [
        ...get(a), ...set(C), ...get(b), ...set(C + 1),
        ...chi(a, b, c), ...set(a), ...chi(b, c, d), ...set(b), ...chi(c, d, e), ...set(c), ...chi(d, e, C), ...set(d), ...chi(e, C, C + 1), ...set(e),
      ];
    }),
    // ι
    ...xorInto(A, [...get(rc), ...load64(0)]),
  ];
}

/** All 24 rounds: `rc` runs from 0 to 184 in steps of 8, which are the round constants' addresses. */
const permute = (A: number, rc: number): Code => [
  ...i32(0), ...set(rc),
  ...LOOP, ...round(A, A + 25, A + 30, rc), ...get(rc), ...i32(8), ...I32_ADD, ...set(rc), ...get(rc), ...i32(192), ...I32_LT_U, ...brIf(0), ...END,
];

/** A function body: its extra locals, as [count, type], and its code. */
const func = (locals: [number, number][], code: Code): Code => {
  const body = [...vec(locals.map(([n, type]) => [...u32(n), type])), ...code, ...END];
  return [...u32(body.length), ...body];
};
/** After the parameters come the round-constant pointer and 31 lanes: 25 of state, 5 of C, 1 of D. */
const LANES: [number, number][] = [[1, I32], [31, I64]];
const F = 0, CHAIN = 1;

/** f(state = 0) */
const f = func(LANES, [
  ...each(25, (i) => [...get(0), ...load64(8 * i), ...set(2 + i)]),
  ...permute(2, 1),
  ...each(25, (i) => [...get(0), ...get(2 + i), ...store64(8 * i)]),
]);

/** chain(block = 0, start = 1, stop = 2). A block fills lanes 0 to 16; 20 bytes are two lanes and the low half of a third. */
const chain = (() => {
  const A = 4, rc = 3;
  return func(LANES, [
    ...BLOCK, ...LOOP,
    ...get(1), ...get(2), ...I32_GE_U, ...brIf(1),
    ...get(0), ...get(1), ...store8(41),
    ...each(25, (i) => [...(i < 17 ? [...get(0), ...load64(8 * i)] : i64(0)), ...set(A + i)]),
    ...permute(A, rc),
    ...get(0), ...get(A), ...store64(42), ...get(0), ...get(A + 1), ...store64(50), ...get(0), ...get(A + 2), ...store32of64(58),
    ...get(1), ...i32(1), ...I32_ADD, ...set(1), ...br(0),
    ...END, ...END,
  ]);
})();

export function buildModule() {
  const type = (params: number): Code => [0x60, ...vec(Array(params).fill([I32])), 0];
  return Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, // "\0asm", version 1
    ...section(1, vec([type(1), type(3)])),
    ...section(3, vec([[F], [CHAIN]])), // each function's type has the function's own number
    ...section(5, vec([[1, 1, 1]])), // one memory, of at least and at most one page
    ...section(7, vec([[...text("mem"), 2, 0], [...text("f"), 0, F], [...text("chain"), 0, CHAIN]])),
    ...section(10, vec([f, chain])),
    ...section(11, vec([[0, ...i32(0), ...END, ...vec(roundConstants().map((b) => [b]))]])), // the constants, at 0
  ]);
}

export const EMBEDDED_PATH = new URL("./keccak.wasm.ts", import.meta.url);
export const embedded = () => `/** Generated by ./keccak.gen.ts. Do not edit: the tests rebuild it and require the same bytes. */
export const KECCAK_WASM =
  "${btoa(String.fromCharCode(...buildModule()))}";
`;

if (process.argv.includes("--write")) {
  writeFileSync(EMBEDDED_PATH, embedded());
  console.log("wrote", EMBEDDED_PATH.pathname);
}
