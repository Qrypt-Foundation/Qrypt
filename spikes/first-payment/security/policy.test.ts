// Isolated accounting model, not a production keystore. Only deterministic public fixtures.
import assert from "node:assert/strict"
import { test } from "node:test"
import { DatabaseSync } from "node:sqlite"
import { mkdtempSync, copyFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LeanSphincsSigner, SIGNATURE_LIMIT, verify } from "../lean/src/leansphincs.ts"

function reserve(db: DatabaseSync, pk: Uint8Array, budget: number) {
  if (!Number.isSafeInteger(budget) || budget < 1 || budget > SIGNATURE_LIMIT) throw Error("Invalid policy")
  // Commit before signing. Failed, interrupted and repeated requests still consume a slot.
  const row = db.prepare("UPDATE usage SET count=count+1 WHERE pk=? AND count<? RETURNING count").get(pk, budget)
  if (!row) throw Error("Unknown or exhausted key")
  return row.count
}

function checkedSign(db: DatabaseSync, pk: Uint8Array, msg: Uint8Array, sign: () => Uint8Array) {
  reserve(db, pk, 3)
  const sig = sign()
  if (verify(pk, msg, sig) !== true) throw Error("Signature withheld")
  return sig
}

test("reserve before use, discard failed output, block exhaustion and exhibit stale restore", () => {
  const dir = mkdtempSync(join(tmpdir(), "qrypt-policy-"))
  const path = join(dir, "usage.sqlite")
  const backup = join(dir, "stale.sqlite")
  const connections: DatabaseSync[] = []
  function open(file: string) {
    const db = new DatabaseSync(file)
    connections.push(db)
    return db
  }
  try {
    const db = open(path)
    const second = open(path)
    const signer = new LeanSphincsSigner(new Uint8Array(32))
    const pk = signer.publicKey
    const msg = new Uint8Array(32)
    db.exec("CREATE TABLE usage(pk BLOB PRIMARY KEY, count INTEGER NOT NULL)")
    db.prepare("INSERT INTO usage VALUES(?,0)").run(pk)
    assert.throws(() => reserve(second, new Uint8Array(32), 3), /Unknown/)
    assert.throws(() => reserve(second, pk, SIGNATURE_LIMIT + 1), /Invalid/)
    const good = checkedSign(db, pk, msg, () => signer.sign(msg))
    copyFileSync(path, backup) // Quiescent SQLite database in default rollback-journal mode.
    const damaged = good.slice()
    damaged[100] ^= 1
    assert.throws(() => checkedSign(second, pk, msg, () => damaged), /withheld/)
    assert.throws(
      () =>
        checkedSign(db, pk, msg, () => {
          throw Error("interrupted")
        }),
      /interrupted/,
    )
    assert.throws(() => reserve(second, pk, 3), /exhausted/)
    assert.throws(() => reserve(open(path), pk, 3), /exhausted/)
    // Local durability does not prevent reusing the budget on a second restored device.
    assert.equal(reserve(open(backup), pk, 3), 2)
  } finally {
    for (const db of connections) db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
