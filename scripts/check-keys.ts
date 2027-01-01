// The limits of a key and of an account's sequence of keys (findings W7 and W9), on the wallet's own key code with an
// in-memory vault. No browser, so each key is derived on this thread and takes a few seconds.
import assert from "node:assert/strict";
import { test } from "node:test";
import { concat, keccak256, slice, toHex, type Hex } from "viem";
import { STANDARD_SIGNING_LIMIT } from "../packages/lean/hegota/protocol.ts";

const local = new Map<string, string>();
const storage = {
  getItem: (k: string) => local.get(k) ?? null,
  setItem: (k: string, v: string) => void local.set(k, v),
  removeItem: (k: string) => void local.delete(k),
};
// As in a browser, its keys are what is stored in it.
Object.assign(globalThis, {
  localStorage: new Proxy(storage, {
    ownKeys: () => [...local.keys()],
    getOwnPropertyDescriptor: (_, k) => (local.has(String(k)) ? { value: local.get(String(k)), enumerable: true, configurable: true } : undefined),
  }),
});
Object.defineProperty(navigator, "locks", { value: { request: (_: string, fn: () => unknown) => fn() }, configurable: true });
// There is no Worker here, and the key code says so every time, which counts the keys it derives.
let derived = 0;
console.warn = () => void derived++;
const { keys, KEY_LIMIT } = await import("../app/src/lib/hegota/keys.ts");
const { makeVault } = await import("../app/src/lib/vault/core.ts");
const { profile } = await import("../app/src/lib/hegota/profile.ts");

/** `room` says whether the browser still takes a write to its local storage. */
function memoryVault(room = () => true) {
  const areas = { local: new Map<string, unknown>(), session: new Map<string, unknown>() };
  return makeVault({
    read: async <T,>(a: "local" | "session", k: string) => areas[a].get(k) as T | undefined,
    write: async (a, k, v) => {
      if (a === "local" && !room()) throw Error("no room left");
      areas[a].set(k, v);
    },
    remove: async (a, k) => void areas[a].delete(k),
    keys: async (a, prefix) => [...areas[a].keys()].filter((k) => k.startsWith(prefix)),
    subscribe: () => () => undefined,
  });
}
const entropy = toHex(new Uint8Array(32).fill(7));
async function at(index: number, securing = false, vault = memoryVault()) {
  const store = keys(vault);
  const [{ pk }] = await store.keysAt(entropy, 0, [index]);
  const w = { ...(await store.wallet(entropy, 0)), index, pk, securing };
  await store.install(vault, w, { password: "a long enough password" });
  return { store, key: (await store.current()).key };
}

test("a rotation never goes past the keys a restore looks through", async () => {
  // The user's own rotation stops 32 keys short, and restores may use those.
  assert.equal((await at(KEY_LIMIT - 34).then(({ store, key }) => store.next(key))).index, KEY_LIMIT - 33);
  const near = await at(KEY_LIMIT - 33);
  await assert.rejects(near.store.next(near.key), /Use Replace recovery phrase/);
  const restored = await at(KEY_LIMIT - 33, true);
  const next = await restored.store.next(restored.key);
  assert.equal(next.index, KEY_LIMIT - 32);
  const end = await at(KEY_LIMIT - 1, true);
  await assert.rejects(end.store.next(end.key), /Use Replace recovery phrase/);
});

test("a restore finds the key at any index it can reach, and derives that one alone (W7)", async () => {
  for (const index of [0, 12, KEY_LIMIT - 1]) {
    const [{ pk }] = await keys(memoryVault()).keysAt(entropy, 0, [index]);
    const fresh = keys(memoryVault());
    derived = 0;
    assert.equal(await fresh.locate(entropy, 0, pk), index);
    assert.equal(derived, 1);
  }
});

test("a key past the limit is not found, nor one that only starts like a key of the account", async () => {
  const store = keys(memoryVault());
  const [past, third] = await store.keysAt(entropy, 0, [KEY_LIMIT, 3]);
  derived = 0;
  assert.equal(await store.locate(entropy, 0, past.pk), null);
  assert.equal(await store.locate(entropy, 1, third.pk), null, "a key of another account");
  assert.equal(derived, 0);
  const twin = concat([slice(third.pk, 0, 20), slice(past.pk, 20)]);
  assert.equal(await store.locate(entropy, 0, twin), null, "all 40 bytes are compared");
});

test("an open wallet knows its public key without deriving it, and a wrong one signs nothing", async () => {
  const vault = memoryVault();
  const store = keys(vault);
  const w = await store.wallet(entropy, 0);
  await store.install(vault, w, { password: "a long enough password" });
  derived = 0;
  const { key } = await keys(vault).current();
  assert.equal(key.pk, w.pk);
  assert.equal(derived, 0);
  const [other] = await store.keysAt(entropy, 0, [1]);
  await store.save({ ...w, pk: other.pk });
  const wrong = keys(vault);
  await assert.rejects(wrong.signDigest((await wrong.current()).key, (keccak256("0x01") + "0011223344556677") as Hex), /Signing key changed/);
});

test("a key at its signing limit still signs a rotation, several times over, and nothing else", async () => {
  const { store, key } = await at(0);
  const counter = profile + ".usage." + keccak256(key.pk);
  const digest = keccak256("0x01") + "0011223344556677";
  localStorage.setItem(counter, String(STANDARD_SIGNING_LIMIT - 32));
  assert(store.rotateSoon(key));
  await assert.rejects(store.signDigest(key, digest as Hex), /reached its signing limit\. Rotate your key/);
  const { buildV3, rotationCallsV3 } = await import("../packages/protocol/src/hegota-account/index.ts");
  const next = await store.next(key);
  const { calls, extraProofs } = rotationCallsV3(next.pk);
  const { tx } = buildV3({
    chainId: 1n,
    account: key.account,
    publicKey: key.pk,
    nonce: 1n,
    calls,
    extraProofs,
    fees: { maxFeePerGas: 1n },
    payment: { kind: "self" },
  });
  await assert.rejects(store.sign(key, tx), /reached its signing limit/);
  await store.sign(key, tx, next);
  assert.equal(Number(localStorage.getItem(counter)), STANDARD_SIGNING_LIMIT - 30, "each request counts, a repeat after a silent worker too");
  localStorage.setItem(counter, String(STANDARD_SIGNING_LIMIT));
  await assert.rejects(store.sign(key, tx, next), /every signature it safely can/);
});

test("signatures a key made on an earlier network count against its limit too", async () => {
  const { store, key } = await at(0);
  const digest = (keccak256("0x01") + "0011223344556677") as Hex;
  const name = ".usage." + keccak256(key.pk);
  const before = "qrypt-hegota-1-1234567812345678-lean160-v1" + name;
  localStorage.setItem(profile + name, "5");
  localStorage.setItem(before, String(STANDARD_SIGNING_LIMIT - 32 - 7));
  await store.signDigest(key, digest);
  assert.deepEqual([localStorage.getItem(profile + name), localStorage.getItem(before)], ["7", String(STANDARD_SIGNING_LIMIT - 39)], "each network keeps its own count");
  await assert.rejects(store.signDigest(key, digest), /reached its signing limit/);
  localStorage.removeItem(before);
  await store.signDigest(key, digest);
  localStorage.removeItem(profile + name);
});

test("a signature the WebAssembly hashes got wrong is made again within the same counted request", async () => {
  const { store, key } = await at(0);
  const digest = (keccak256("0x01") + "0011223344556677") as Hex;
  const counter = profile + ".usage." + keccak256(key.pk);
  const count = () => Number(localStorage.getItem(counter));
  localStorage.setItem(counter, "0");
  const signature = await store.signDigest(key, digest);
  const each = count();
  const Real = WebAssembly.Instance;
  let countedFirst = 0;
  // Right for as long as the key is generated and checked, wrong from the first hash chain of the signature on.
  WebAssembly.Instance = function (module: WebAssembly.Module) {
    countedFirst = count();
    const real = new Real(module).exports as unknown as { mem: WebAssembly.Memory; chain(block: number, start: number, stop: number): void };
    let chains = 0;
    const chain = (block: number, start: number, stop: number) => {
      real.chain(block, start, stop);
      if (++chains > (2 * 1024 + 2) * 40) new Uint8Array(real.mem.buffer)[block + 42] ^= 1;
    };
    return { exports: { ...real, chain } };
  } as unknown as typeof WebAssembly.Instance;
  derived = 0;
  try {
    assert.equal(await store.signDigest(key, digest), signature, "the same bytes, so the key has signed one message once more, not two");
  } finally {
    WebAssembly.Instance = Real;
  }
  assert.equal(derived, 2, "one warning for the missing worker, one for the signature made again");
  assert.equal(countedFirst, 2 * each, "counted before the signer started");
  assert.equal(count(), 2 * each, "and not again for the second try");
});

test("the record of an earlier test build says how to get the wallet back (L4)", async () => {
  const vault = memoryVault();
  await at(0, false, vault);
  await vault.keyStore.save(slice((await vault.keyStore.seed())!, 0, 93));
  await assert.rejects(keys(vault).current(), /earlier test build of Qrypt made this wallet\. Restore it with your 24-word recovery phrase/);
});

test("with no room to note a session's end, none starts, and Lock still ends the one before (L5)", async () => {
  let room = true;
  const vault = memoryVault(() => room);
  await at(0, false, vault);
  room = false;
  await vault.lock();
  assert.equal(await vault.state(), "locked");
  await assert.rejects(vault.unlockWithPassword("a long enough password"), /no room left/);
  assert.equal(await vault.state(), "locked");
  room = true;
  await vault.unlockWithPassword("a long enough password");
  assert.equal(await vault.state(), "unlocked");
});
