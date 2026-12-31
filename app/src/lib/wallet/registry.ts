import { daisugiLean } from "../../../../packages/protocol/src/profiles"
import { accountVault } from "@/lib/vault/web"
import { keyring } from "../lean/keys"
import { hegotaDriver } from "../hegota/driver"
import { profile as hegotaId } from "../hegota/keys"
import { prefix as hegotaPrefix } from "../hegota/slots"
import type { WalletDriver } from "./driver"

function savedSlots(prefix: string) {
  return Object.keys(localStorage)
    .flatMap((key) => {
      if (!key.startsWith(prefix)) return []
      const match = /^([1-9]\d{0,5})\.vault$/.exec(key.slice(prefix.length))
      return match ? [Number(match[1])] : []
    })
    .sort((a, b) => a - b)
}
export const slots = () => savedSlots(hegotaPrefix)

// Old vaults remain readable without contacting the retired chain.
function archive(vault: WalletDriver["vault"], next: number): WalletDriver {
  const keys = keyring(vault)
  const retired = () => {
    throw Error(
      "Daisugi retired on 14 December 2026. Keep your encrypted backup. Create a separate Hegotá account for new payments."
    )
  }
  return {
    vault,
    network: daisugiLean.network,
    signature: daisugiLean.label,
    archive: true,
    create: retired,
    recover: retired,
    restore: retired,
    addAccount: async () => next,
    archiveBackup: {
      async restore(file, password, protection) {
        const { record } = await keys.unpack(file, password)
        await keys.install(record, protection)
      },
      backup: keys.backup,
      async verify(file, password, target) {
        const { account } = await keys.unpack(file, password)
        if (account.pk !== target.keyId || account.address !== target.address)
          throw Error("Backup belongs to another account.")
      },
    },
    async refresh(local) {
      const a = await keys.current()
      local({ address: a.address, keyId: a.pk }, false)
      return retired()
    },
  }
}
export function openWallet(query: URLSearchParams) {
  const id = query.get("profile")
  const old = id === "lean" || id === "daisugi" || id === daisugiLean.id
  if ((!old && id !== null && id !== "hegota" && id !== hegotaId) || query.has("network") || query.has("chainId"))
    return null
  const prefix = "qrypt.wallet." + (old ? daisugiLean.id : hegotaId) + "."
  const slots = () => savedSlots(prefix)
  const saved = slots()
  // With nothing saved, a bookmark to any account opens a new wallet.
  const number = saved.length ? Number(query.get("account") ?? saved[0]) : 1
  const available = saved.length ? saved[saved.length - 1] + 1 : 1
  if (!Number.isSafeInteger(number) || number > 999999 || (!saved.includes(number) && number !== available)) return null
  const vaultAt = (n: number) => accountVault(prefix, n)
  const vault = vaultAt(number)
  return {
    number,
    driver: old ? archive(vault, available) : hegotaDriver(vault, { slot: number, slots, vaultAt }),
    slots,
  }
}
