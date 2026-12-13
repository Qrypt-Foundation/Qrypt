// Loads build/leansphincs.wasm. One instance holds one key, mirroring LeanSphincsSigner.
const SIG_SIZE = 7740

interface Exports {
  memory: WebAssembly.Memory
  seedPtr(): number
  msgPtr(): number
  pkPtr(): number
  sigPtr(): number
  setup(): void
  sign(): number
}

export class WasmLeanSphincsSigner {
  readonly publicKey: Uint8Array
  readonly #x: Exports

  /** Instantiation (fresh linear memory) plus expandKey and the top tree. */
  constructor(module: WebAssembly.Module, seed: Uint8Array) {
    if (seed.length !== 32) throw new RangeError(`seed must be 32 bytes, got ${seed.length}`)
    this.#x = new WebAssembly.Instance(module, {}).exports as unknown as Exports
    const x = this.#x
    new Uint8Array(x.memory.buffer, x.seedPtr(), 32).set(seed)
    x.setup()
    this.publicKey = new Uint8Array(x.memory.buffer, x.pkPtr(), 32).slice()
  }

  sign(msg: Uint8Array): Uint8Array {
    if (msg.length !== 32) throw new RangeError(`message must be 32 bytes, got ${msg.length}`)
    const x = this.#x
    new Uint8Array(x.memory.buffer, x.msgPtr(), 32).set(msg)
    if (x.sign() !== 1) throw new Error("no codeword")
    return new Uint8Array(x.memory.buffer, x.sigPtr(), SIG_SIZE).slice()
  }
}
