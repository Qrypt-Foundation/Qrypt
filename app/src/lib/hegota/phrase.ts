import { hmac } from "@noble/hashes/hmac"
import { sha512 } from "@noble/hashes/sha512"
import { bytesToHex } from "@noble/hashes/utils"
import {
  entropyToMnemonic,
  generateMnemonic,
  mnemonicToEntropy,
  mnemonicToSeed,
  validateMnemonic,
} from "@scure/bip39"
import { wordlist } from "@scure/bip39/wordlists/english"

/**
 * The recovery phrase of a Qrypt wallet: lean-sphincs wallet/key-derivation.md (PR #117, 6d62508f2).
 *
 *   B      = BIP-39 seed of the 24 words, PBKDF2-HMAC-SHA512, 2048 rounds
 *   root   = HMAC-SHA512(key "leanSPHINCS seed", B)
 *   child  = HMAC-SHA512(c, 0x00 ‖ k ‖ ser32(2^31 + i)), every level hardened
 *   S      = k at m/44'/1272979177'/account'/0'/index', taken as is
 *
 * Nothing here touches the DOM, so it runs in Node tests and in the browser alike.
 */

/** CRC-32 of the ASCII string `leanSPHINCS`. */
export const SCHEME = 1272979177
const PURPOSE = 44
const FIXED = 0
const HARDENED = 0x80000000
const LABEL = new TextEncoder().encode("leanSPHINCS seed")
const WORDS = 24

/** Account and key index stay below 2^31, so the hardening bit can be added. */
const level = (n: number) => Number.isSafeInteger(n) && n >= 0 && n < HARDENED

const words = (phrase: string) => phrase.trim().split(/\s+/).filter(Boolean)

/** One lowercase word per space, as BIP-39 wants it. Does not validate. */
export const normalizePhrase = (input: string) =>
  words(input.normalize("NFKD").toLowerCase()).join(" ")

/** True for a well-formed BIP-39 phrase of exactly 24 English words. A shorter phrase caps every key at its own entropy. */
export function isValidPhrase(input: string) {
  const phrase = normalizePhrase(input)
  return words(phrase).length === WORDS && validateMnemonic(phrase, wordlist)
}

/** Throws a readable error for anything but a valid 24-word phrase, and returns it normalized. */
export function checkedPhrase(input: string) {
  const phrase = normalizePhrase(input)
  const count = words(phrase).length
  if (count !== WORDS)
    throw Error(
      "A recovery phrase has 24 words. This has " + count + "."
    )
  if (!validateMnemonic(phrase, wordlist))
    throw Error("These words are not a valid recovery phrase. Check each word.")
  return phrase
}

/** A new random 24-word phrase (256 bits of entropy). */
export const generatePhrase = () => generateMnemonic(wordlist, 256)

/** The 32 bytes of entropy a 24-word phrase encodes, which is all a vault or a passkey recovery needs to keep. */
export const phraseToEntropy = (input: string) =>
  mnemonicToEntropy(checkedPhrase(input), wordlist)

export function entropyToPhrase(entropy: Uint8Array) {
  if (entropy.length !== 32)
    throw Error("A recovery phrase holds 32 bytes of entropy.")
  return entropyToMnemonic(entropy, wordlist)
}

/** B: PBKDF2-HMAC-SHA512, 2048 rounds, salt `mnemonic` ‖ passphrase. Refuses any phrase that is not 24 valid words. */
export async function bip39Seed(input: string, passphrase = "") {
  return mnemonicToSeed(checkedPhrase(input), passphrase)
}

export type Node = { k: Uint8Array; c: Uint8Array }
const split = (i: Uint8Array): Node => ({ k: i.slice(0, 32), c: i.slice(32) })

export const masterNode = (seed: Uint8Array) => split(hmac(sha512, LABEL, seed))

export function childNode(parent: Node, index: number): Node {
  if (!level(index)) throw Error("A path level must be below 2^31.")
  const data = new Uint8Array(37)
  data.set(parent.k, 1)
  new DataView(data.buffer).setUint32(33, HARDENED + index)
  return split(hmac(sha512, parent.c, data))
}

/** The five levels of `m/44'/1272979177'/account'/0'/index'`. Every other path is refused. */
export function pathOf(account: number, index: number) {
  if (!level(account) || !level(index))
    throw Error("Account and key index must be below 2^31.")
  return [PURPOSE, SCHEME, account, FIXED, index]
}

/** S, the 32-byte keygen seed of an account's key number `index`, from B. */
export function seedAt(seed: Uint8Array, account: number, index: number) {
  if (seed.length !== 64) throw Error("B is 64 bytes.")
  return pathOf(account, index)
    .reduce(childNode, masterNode(seed))
    .k.slice()
}

/**
 * Derives from the phrase's entropy. The passphrase is part of B, so a wallet that uses one must pass it every time;
 * Qrypt itself creates phrases without one.
 */
export async function seedFromEntropy(
  entropy: Uint8Array,
  account: number,
  index: number,
  passphrase = ""
) {
  const seed = await bip39Seed(entropyToPhrase(entropy), passphrase)
  try {
    return seedAt(seed, account, index)
  } finally {
    seed.fill(0)
  }
}

export const seedHex = (s: Uint8Array) => "0x" + bytesToHex(s)

/** The wallet-facing derivation: B once, then any number of (account, index) seeds, as lowercase hex. */
export async function phraseDeriver(entropy: Uint8Array, passphrase = "") {
  const seed = await bip39Seed(entropyToPhrase(entropy), passphrase)
  return {
    at: (account: number, index: number) =>
      seedHex(seedAt(seed, account, index)) as `0x${string}`,
    wipe: () => seed.fill(0),
  }
}
