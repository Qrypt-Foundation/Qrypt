/**
 * The signer callers use: scheme.ts's, on the WebAssembly hashes where those work and on scheme.ts's own everywhere else.
 * The signature bytes are the same either way.
 *
 * Nothing the WebAssembly hashes computed is trusted unchecked. Against a module that computes wrongly, two leaves of every
 * new key are computed both ways, and every signature has to pass scheme.ts's `verify`, which uses viem's Keccak. Against a
 * single fault, every key and every signature is computed twice. After a failure the key is generated again without
 * WebAssembly and stays that way.
 */
import { equalBytes } from "../bytes.js";
import { Hashes, LeanSphincs as Reference, MSG_LEN, PROFILES, SEED_LEN, checkLen, verify, type Profile } from "./scheme.js";
import { WasmHashes } from "./wasm.js";

const slow = () => console.warn("The WebAssembly leanSPHINCS hashes failed. Signing with the slower TypeScript ones.");

/** Whether both hashes give the same leaf of the top tree. */
const agree = (wasm: WasmHashes, S: Uint8Array, leaf: number) =>
  equalBytes(wasm.wotsPk(S, 2, 0, leaf), new Hashes(wasm.P).wotsPk(S, 2, 0, leaf));

export class LeanSphincs {
  readonly publicKey: Uint8Array;
  readonly profile: Profile;
  readonly #seed: Uint8Array;
  #key: Reference;
  /** Null once the key uses scheme.ts's hashes. */
  #wasm: WasmHashes | null = null;

  constructor(seed: Uint8Array, profile: Profile = "standard") {
    checkLen("seed", seed, SEED_LEN);
    // Not `slice`, which shares its memory with the caller where the seed is a Node Buffer.
    const S = new Uint8Array(seed);
    let wasm: WasmHashes | undefined;
    let key: Reference | undefined;
    try {
      const fast = new Reference(S, profile, (P) => {
        wasm = new WasmHashes(P);
        if (!agree(wasm, S, 0)) throw Error("first leaf");
        return wasm;
      });
      // A fault in any other leaf gives an address that no key can spend from, and nothing later would show it in time.
      if (!equalBytes(new Reference(S, profile, () => wasm!).publicKey, fast.publicKey)) throw Error("two different keys");
      // Again on the last leaf: by now the engine has replaced its first machine code with its optimized one.
      if (!agree(wasm!, S, 2 ** PROFILES[profile].b - 1)) throw Error("last leaf");
      key = fast;
      this.#wasm = wasm!;
    } catch {
      slow();
    } finally {
      wasm?.wipe();
    }
    this.#key = key ?? new Reference(S, profile);
    this.#seed = S;
    this.profile = profile;
    this.publicKey = this.#key.publicKey;
  }

  /**
   * sign: deterministic, over a 40-byte message. The caller must stay under PROFILES[profile].limit requests per key.
   * One call is one request: a signature that fails the check is dropped here, so at most one leaves.
   */
  sign(m: Uint8Array): Uint8Array {
    checkLen("message", m, MSG_LEN);
    const wasm = this.#wasm;
    if (!wasm) return this.#key.sign(m);
    try {
      const sig = this.#key.sign(m);
      // `verify` accepts most signatures with a fault in a tree's other leaves, but there a one-time key has signed a second
      // value, which helps a forger. Only the same bytes again rule that out.
      if (verify(this.publicKey, m, sig) && equalBytes(this.#key.sign(m), sig)) return sig;
    } catch {
      // Signed again below.
    } finally {
      wasm.wipe();
    }
    slow();
    const key = new Reference(this.#seed, this.profile);
    if (!equalBytes(key.publicKey, this.publicKey)) throw Error("the key's public key was wrong");
    this.#key = key;
    this.#wasm = null;
    return key.sign(m);
  }
}
