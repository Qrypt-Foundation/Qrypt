import { useState } from "react"
import { useVaultState, useKeepAlive } from "@/components/vault/use-vault"
import { UnlockScreen } from "@/components/vault/unlock-screen"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { storedAccount, type Deployment } from "@/lib/qpay"
import { createBackup, downloadBackup } from "@/lib/keys"
import type { VaultApi } from "@/lib/vault/core"
import data from "../../../deployments/701563864.json"
export function FalconArchive({ vault }: { vault: VaultApi }) {
  const state = useVaultState(vault)
  useKeepAlive(vault, state === "unlocked")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const deployment = data as unknown as Deployment
  const account = storedAccount(deployment)
  const home = location.protocol === "chrome-extension:" ? "wallet.html" : "/app"
  const back = (
    <a className="underline" href={home} onClick={() => void vault.lock()}>
      Open Hegotá
    </a>
  )
  if (state === "locked") return <UnlockScreen vault={vault} alternative={back} />
  return (
    <main className="mx-auto grid max-w-md gap-5 p-6">
      <h1 className="text-xl font-semibold">Daisugi · Falcon archive</h1>
      <p>Daisugi has retired. Keep your backup for this network. It cannot restore a Hegotá wallet.</p>
      {state === "unlocked" && account ? (
        <>
          <p className="font-mono break-all">{account}</p>
          <label>
            Backup password
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <Button
            disabled={password.length < 10}
            onClick={async () => {
              try {
                downloadBackup(await createBackup(deployment, account, password))
                setPassword("")
              } catch (e) {
                setError(String(e))
              }
            }}
          >
            Download encrypted backup
          </Button>
          <Button variant="outline" onClick={() => void vault.lock()}>
            Lock wallet
          </Button>
        </>
      ) : (
        <p>No active Falcon account on this device.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {back}
    </main>
  )
}
