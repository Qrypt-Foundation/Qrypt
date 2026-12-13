import { WasmLeanSphincsSigner } from "../../../../packages/lean/wasm-signer"
import { verify } from "../../../../packages/lean/leansphincs"
import wasm from "./signer.wasm?url"
import { bytesToHex, hexToBytes, type Hex } from "viem"

// One short-lived worker per operation. Only release a signature after a separate JS verification.
self.onmessage = async ({ data }: MessageEvent<{ seed: Hex; digest?: Hex }>) => {
  const seed = hexToBytes(data.seed)
  try {
    const binary = await (await fetch(wasm)).arrayBuffer()
    if (
      bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", binary))) !==
      "0xe1753edfabf09f665f47c1d1e88b6b75c876952d445f757fdebd81e3a51cb6bc"
    )
      throw Error("Unexpected signer module")
    const signer = new WasmLeanSphincsSigner(await WebAssembly.compile(binary), seed)
    const pk = bytesToHex(signer.publicKey)
    if (!data.digest) return self.postMessage({ pk })
    const message = hexToBytes(data.digest)
    const sig = signer.sign(message)
    if (verify(signer.publicKey, message, sig) !== true) throw Error("Signature failed local verification")
    self.postMessage({ pk, signature: bytesToHex(sig) })
  } catch (error) {
    self.postMessage({ error: (error as Error).message })
  } finally {
    seed.fill(0)
  }
}
