/**
 * The scheme's hashes on a small WebAssembly Keccak, about 25 times as fast as viem's. It computes hashes only: the trees,
 * addresses and the signature's layout stay scheme.ts's. The constructor throws where WebAssembly is missing or blocked.
 *
 * The module is embedded, so nothing is fetched, and it compiles synchronously, so nothing is awaited. One instance belongs
 * to one key. Its page holds secrets while it hashes them; the owner calls `wipe` after each key generation and signature.
 */
import { CHAIN, Hashes, N, adrs } from "./scheme.js";
import { KECCAK_WASM } from "./keccak.wasm.js";

type Keccak = { mem: WebAssembly.Memory; f(state: number): void; chain(block: number, start: number, stop: number): void };

const RATE = 136;
// The page: round constants (192 bytes), one sponge state (200), then the padded input.
const STATE = 192;
const INPUT = 392;

export class WasmHashes extends Hashes {
  readonly #keccak: Keccak;
  readonly #bytes: Uint8Array;
  readonly #words: Uint32Array;

  constructor(P: Uint8Array) {
    super(P);
    const module = new WebAssembly.Module(Uint8Array.from(atob(KECCAK_WASM), (c) => c.charCodeAt(0)));
    this.#keccak = new WebAssembly.Instance(module).exports as Keccak;
    this.#bytes = new Uint8Array(this.#keccak.mem.buffer);
    this.#words = new Uint32Array(this.#keccak.mem.buffer);
  }

  /** Zeroes everything but the round constants. */
  wipe() {
    this.#bytes.fill(0, STATE);
  }

  override hash(...parts: Uint8Array[]) {
    return this.#sponge(0x01, 32, parts);
  }

  override xof(length: number, ...parts: Uint8Array[]) {
    return this.#sponge(0x1f, length, parts);
  }

  override th(address: Uint8Array, x: Uint8Array) {
    return this.#sponge(0x01, N, [this.P, address, x]);
  }

  override chain(layer: number, tree: number, leaf: number, i: number, value: Uint8Array, start: number, stop: number) {
    this.#load(0x01, [this.P, adrs(layer, tree, CHAIN, leaf, i), value]);
    this.#keccak.chain(INPUT, start, stop);
    const at = INPUT + this.P.length + 22;
    return this.#bytes.slice(at, at + N);
  }

  /** Writes the parts and their padding at INPUT, and returns where the last block ends. */
  #load(suffix: number, parts: Uint8Array[]) {
    let at = INPUT;
    for (const part of parts) {
      this.#bytes.set(part, at);
      at += part.length;
    }
    const end = INPUT + RATE * (Math.floor((at - INPUT) / RATE) + 1);
    // `set` refuses a part that does not fit, but `fill` would cut off the padding in silence.
    if (end > this.#bytes.length) throw RangeError("too long for the page");
    this.#bytes.fill(0, at, end);
    this.#bytes[at] = suffix;
    this.#bytes[end - 1] |= 0x80;
    return end;
  }

  #sponge(suffix: number, length: number, parts: Uint8Array[]) {
    const end = this.#load(suffix, parts);
    this.#bytes.fill(0, STATE, STATE + 200);
    for (let block = INPUT; block < end; block += RATE) {
      for (let i = 0; i < RATE / 4; i++) this.#words[STATE / 4 + i] ^= this.#words[block / 4 + i];
      this.#keccak.f(STATE);
    }
    const out = new Uint8Array(length);
    for (let at = 0; at < length; at += RATE) {
      if (at) this.#keccak.f(STATE);
      out.set(this.#bytes.subarray(STATE, STATE + Math.min(RATE, length - at)), at);
    }
    return out;
  }
}
