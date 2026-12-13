import { daisugiLean } from "../../../../packages/protocol/src/profiles"
import { accountVault } from "@/lib/vault/web"
import { leanDriver } from "@/lib/lean/driver"

// Only explicitly registered versions enter the runtime allowlist. Never infer a
// signer or RPC from arbitrary URL parameters, backup metadata or a chain ID.
const enabled = { spec: daisugiLean, create: leanDriver }
const prefix = "qrypt.wallet." + enabled.spec.id + "."
export const slots = () =>
  Object.keys(localStorage)
    .flatMap((key) => {
      if (!key.startsWith(prefix)) return []
      const match = /^([1-9]\d{0,5})\.vault$/.exec(key.slice(prefix.length))
      return match ? [Number(match[1])] : []
    })
    .sort((a, b) => a - b)
export function openWallet(query: URLSearchParams) {
  const profile = query.get("profile")
  if ((profile !== null && profile !== "lean" && profile !== enabled.spec.id) || query.has("network") || query.has("chainId"))
    return null
  const saved = slots()
  const number = Number(query.get("account") ?? saved[0] ?? 1)
  const available = saved.length ? saved[saved.length - 1] + 1 : 1
  if (!Number.isSafeInteger(number) || number > 999999 || (!saved.includes(number) && number !== available)) return null
  return { number, driver: enabled.create(accountVault(prefix + number)), slots }
}
