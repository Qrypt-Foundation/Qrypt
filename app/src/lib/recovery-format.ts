import { sha256, toBytes, type Address, type Hex } from "viem"

/** Shared by the browser and /api/recovery: what is stored, and the exact text the signing key signs to store it. */
export interface RecoveryRecord {
  /** 2: the sealed payload is the recovery phrase's 32 bytes of entropy. 1 held a seed, and no Hegotá wallet reads it. */
  v: 1 | 2
  account: Address
  iv: Hex
  ct: Hex
  prfSalt: Hex
}

/** What the recovery store returns: every record saved under one passkey, each authorized by its own account's key. */
export interface RecoveryRecords {
  records: RecoveryRecord[]
}

export const recoveryMessage = (id: Hex, record: RecoveryRecord, ts: number) =>
  `Qrypt recovery v1\n${id}\n${record.account.toLowerCase()}\n${sha256(toBytes(JSON.stringify(record)))}\n${ts}`
