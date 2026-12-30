import type { Hex } from "viem"
import type { KeyStore } from "../keystore"

/**
 * The encrypted key store shared by the website and the extension. A random data key encrypts the wallet key material; the
 * data key is wrapped once per way of unlocking: a password (PBKDF2) and/or a passkey (WebAuthn PRF through HKDF).
 * Unlocking puts the data key in the backend's session area, and it locks again after 15 idle minutes.
 *
 * Vaults of one wallet share a group prefix. Every session names the epoch it was opened in, and locking starts a new
 * epoch in durable storage, which every tab reads: a session from an earlier epoch is over wherever it is kept.
 */

export interface Sealed {
  iv: Hex
  ct: Hex
}
export interface PasswordWrap extends Sealed {
  salt: Hex
  iterations: number
}
export interface PasskeyWrap extends Sealed {
  credentialId: string
  prfSalt: Hex
}
/** How a vault is unlocked: the data key and every wrap of it. Sibling vaults of one phrase can share it. */
export interface SharedProtection {
  dataKey: Hex
  wraps: Vault["dataKey"]
}
interface Vault {
  v: 1
  // `byTouchId` is the stored name from the extension's first release; it holds any passkey wrap.
  dataKey: { byPassword?: PasswordWrap; byTouchId?: PasskeyWrap }
  seed?: Sealed
  pendingSeed?: Sealed
}
interface Session {
  dataKey: Hex
  lastActive: number
  /** The group's epoch when it was opened. */
  epoch?: Hex
}
/** What the owner shows to open a vault: the password, or the key a passkey derives. */
export type Unlock = { password: string } | { passkey: CryptoKey }

/** Where a vault lives: a durable area for the sealed vault, and a short-lived one for the unlocked data key. */
export interface VaultBackend {
  read<T>(area: "local" | "session", key: string): Promise<T | undefined>
  write(area: "local" | "session", key: string, value: unknown): Promise<void>
  remove(area: "local" | "session", key: string): Promise<void>
  /** The keys of an area that start with `prefix`. */
  keys(area: "local" | "session", prefix: string): Promise<string[]>
  subscribe(listener: () => void): () => void
}

export type VaultState = "none" | "locked" | "unlocked"

const PBKDF2_ITERATIONS = 600_000
export const AUTO_LOCK_MS = 15 * 60 * 1000

export const toHex = (b: ArrayBuffer | Uint8Array): Hex =>
  `0x${Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("")}` as Hex
export const fromHex = (h: Hex): Uint8Array<ArrayBuffer> => Uint8Array.from(h.slice(2).match(/../g) ?? [], (x) => parseInt(x, 16))
export const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))

const aes = (raw: Uint8Array<ArrayBuffer>) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"])

export async function seal(key: CryptoKey, plain: Uint8Array<ArrayBuffer>): Promise<Sealed> {
  const iv = random(12)
  return { iv: toHex(iv), ct: toHex(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain)) }
}
export const open = async (key: CryptoKey, s: Sealed) =>
  new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromHex(s.iv) }, key, fromHex(s.ct)))

export async function passwordKey(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"])
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, { name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ])
}

async function wrapForPassword(dataKey: Uint8Array<ArrayBuffer>, password: string): Promise<PasswordWrap> {
  const salt = random(16)
  return { ...(await seal(await passwordKey(password, salt, PBKDF2_ITERATIONS), dataKey)), salt: toHex(salt), iterations: PBKDF2_ITERATIONS }
}

/** A key that unlocks the vault through a passkey: the KEK derived from its PRF output, and how to ask for it again. */
export interface PasskeyKey {
  kek: CryptoKey
  credentialId: string
  prfSalt: Hex
}

/** `group` is the storage prefix of every vault that locks together with this one. */
export function makeVault(backend: VaultBackend, namespace = "eyrie", group = namespace + ".") {
  const VAULT = namespace + ".vault"
  const SESSION = namespace + ".session"
  const EPOCH = group + "epoch"
  const readVault = () => backend.read<Vault>("local", VAULT)
  const writeVault = (v: Vault) => backend.write("local", VAULT, v)
  const epoch = () => backend.read<Hex>("local", EPOCH)
  /** Deletes the group's sessions from earlier epochs that this context can reach. */
  async function dropEnded() {
    const now = await epoch()
    for (const key of await backend.keys("session", group)) {
      if (!key.endsWith(".session")) continue
      const s = await backend.read<Session>("session", key)
      if (s && s.epoch !== now) await backend.remove("session", key)
    }
  }
  const readSession = async () => {
    const s = await backend.read<Session>("session", SESSION)
    if (!s) return undefined
    if (s.epoch !== (await epoch())) {
      await dropEnded()
      return undefined
    }
    return Date.now() - s.lastActive < AUTO_LOCK_MS ? s : undefined
  }
  const startSession = async (dataKey: Uint8Array) => {
    // Without an epoch to end, Lock could not reach this session from another tab. So with no room for one, nothing unlocks.
    if (!(await epoch())) await backend.write("local", EPOCH, toHex(random(8)))
    await backend.write("session", SESSION, { dataKey: toHex(dataKey), lastActive: Date.now(), epoch: await epoch() } satisfies Session)
  }
  const unlocked = async () => {
    const s = await readSession()
    if (!s) throw new Error("Unlock the wallet first.")
    return { s, vault: (await readVault())! }
  }

  async function openField(field: "seed" | "pendingSeed"): Promise<Hex | null> {
    const [vault, s] = await Promise.all([readVault(), readSession()])
    const sealed = vault?.[field]
    if (!sealed || !s) return null
    return toHex(await open(await aes(fromHex(s.dataKey)), sealed))
  }

  async function sealField(field: "seed" | "pendingSeed", value: Hex | null) {
    const { s, vault } = await unlocked()
    const next = { ...vault }
    if (value) next[field] = await seal(await aes(fromHex(s.dataKey)), fromHex(value))
    else delete next[field]
    await writeVault(next)
  }

  async function dataKeyFrom(unlock: Unlock) {
    const wraps = (await readVault())?.dataKey
    if ("passkey" in unlock) {
      if (!wraps?.byTouchId) throw new Error("No passkey is set up for this wallet.")
      return open(unlock.passkey, wraps.byTouchId).catch(() => {
        throw new Error("This passkey does not open this wallet.")
      })
    }
    const w = wraps?.byPassword
    if (!w) throw new Error("This wallet has no password; unlock it with your passkey.")
    return passwordKey(unlock.password, fromHex(w.salt), w.iterations)
      .then((kek) => open(kek, w))
      .catch(() => {
        throw new Error("Wrong password.")
      })
  }
  const unlock = async (u: Unlock) => startSession(await dataKeyFrom(u))

  const keyStore: KeyStore = {
    seed: () => openField("seed"),
    save: (seed) => sealField("seed", seed),
    pending: { get: () => openField("pendingSeed"), set: (seed) => sealField("pendingSeed", seed) },
    clear: async () => {
      await backend.remove("local", VAULT)
      await backend.remove("session", SESSION)
    },
  }

  return {
    keyStore,

    async state(): Promise<VaultState> {
      if (!(await readVault())) return "none"
      return (await readSession()) ? "unlocked" : "locked"
    },

    /** Creates a vault with at least one way to unlock it, and leaves it unlocked. */
    async create(unlockWith: { password?: string; passkey?: PasskeyKey }, initialSeed?: Hex) {
      if (!unlockWith.password && !unlockWith.passkey) throw new Error("A vault needs a password or a passkey.")
      const dataKey = random(32)
      const p = unlockWith.passkey
      await writeVault({
        v: 1,
        seed: initialSeed ? await seal(await aes(dataKey), fromHex(initialSeed)) : undefined,
        dataKey: {
          byPassword: unlockWith.password ? await wrapForPassword(dataKey, unlockWith.password) : undefined,
          byTouchId: p ? { ...(await seal(p.kek, dataKey)), credentialId: p.credentialId, prfSalt: p.prfSalt } : undefined,
        },
      })
      await startSession(dataKey)
    },

    /** The unlocked vault's data key and its wraps, so another vault of the same wallet opens with the same password or passkey. */
    async share(): Promise<SharedProtection> {
      const { s, vault } = await unlocked()
      return { dataKey: s.dataKey, wraps: vault.dataKey }
    },

    /** Writes a vault under a shared protection and leaves it locked. */
    async createShared(shared: SharedProtection, initialSeed: Hex) {
      await writeVault({ v: 1, seed: await seal(await aes(fromHex(shared.dataKey)), fromHex(initialSeed)), dataKey: shared.wraps })
    },

    /** Unlocks this vault with a sibling's data key, for the one slot that is about to open. */
    openShared: (shared: SharedProtection) => startSession(fromHex(shared.dataKey)),

    /**
     * Takes over `shared`'s unlock wraps if this vault holds the same data key, so a password or passkey change made in
     * one account of a wallet reaches its siblings and the old way in stops working for all of them. False otherwise.
     */
    async adoptProtection(shared: SharedProtection) {
      const vault = await readVault()
      if (!vault?.seed) return false
      try {
        await open(await aes(fromHex(shared.dataKey)), vault.seed)
      } catch {
        return false
      }
      await writeVault({ ...vault, dataKey: shared.wraps })
      return true
    },

    /** Commit the already sealed pending key in a single durable write. */
    async promotePending() {
      const { vault } = await unlocked()
      if (!vault.pendingSeed) throw new Error("No pending key.")
      await writeVault({ ...vault, seed: vault.pendingSeed, pendingSeed: undefined })
    },

    unlock,
    unlockWithPassword: (password: string) => unlock({ password }),
    unlockWithPasskey: (passkey: CryptoKey) => unlock({ passkey }),

    /** The key material, for an owner who just proved it is them. Neither needs nor starts a session. */
    async reveal(u: Unlock): Promise<Hex> {
      const dataKey = await dataKeyFrom(u)
      const seed = (await readVault())?.seed
      if (!seed) throw new Error("This wallet holds no key.")
      return toHex(await open(await aes(dataKey), seed))
    },

    /** Ends every session of the group: this one, its siblings' and the ones other tabs hold. */
    async lock() {
      await backend.remove("session", SESSION)
      // With no room for a new epoch, taking the old one away ends the same sessions.
      await backend.write("local", EPOCH, toHex(random(8))).catch(() => backend.remove("local", EPOCH))
      await dropEnded()
    },

    /** Keeps an unlocked session alive while the user is active. */
    async touch() {
      const s = await readSession()
      if (s) await backend.write("session", SESSION, { ...s, lastActive: Date.now() })
    },

    /** Sets or replaces the password. With an existing password, `current` must match it. */
    async setPassword(next: string, current?: string) {
      const vault = await readVault()
      if (vault?.dataKey.byPassword) {
        if (current === undefined) throw new Error("Enter the current password.")
        await unlock({ password: current })
      }
      const { s, vault: v } = await unlocked()
      await writeVault({ ...v, dataKey: { ...v.dataKey, byPassword: await wrapForPassword(fromHex(s.dataKey), next) } })
    },

    async addPasskey(p: PasskeyKey) {
      const { s, vault } = await unlocked()
      await writeVault({
        ...vault,
        dataKey: { ...vault.dataKey, byTouchId: { ...(await seal(p.kek, fromHex(s.dataKey))), credentialId: p.credentialId, prfSalt: p.prfSalt } },
      })
    },

    async removePasskey() {
      const vault = await readVault()
      if (!vault) return
      if (!vault.dataKey.byPassword) throw new Error("Set a password first, or you'd have no way to unlock.")
      await writeVault({ ...vault, dataKey: { byPassword: vault.dataKey.byPassword } })
    },

    passkey: async () => (await readVault())?.dataKey.byTouchId,
    hasPassword: async () => !!(await readVault())?.dataKey.byPassword,
    onChange: (listener: () => void) => backend.subscribe(listener),
  }
}

export type VaultApi = ReturnType<typeof makeVault>
