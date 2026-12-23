import { useEffect, useState } from "react"
import { FingerprintIcon, LockKeyholeIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { askPasskey } from "@/lib/passkey"
import type { Unlock, VaultApi } from "@/lib/vault/core"

/** Asks for the vault's passkey or password, Face ID first. `action` is the verb on the buttons. */
export function UnlockForm({ vault, action = "Unlock", onUnlock }: { vault: VaultApi; action?: string; onUnlock: (unlock: Unlock) => Promise<void> }) {
  const [methods, setMethods] = useState<{ passkey?: string; password: boolean } | null>(null)
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [working, setWorking] = useState(false)

  useEffect(() => {
    Promise.all([vault.passkey(), vault.hasPassword()]).then(([p, hasPassword]) => setMethods({ passkey: p?.credentialId, password: hasPassword }))
  }, [vault])

  const attempt = async (get: () => Promise<Unlock>) => {
    setWorking(true)
    setError(null)
    try {
      await onUnlock(await get())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {methods?.passkey && (
        <Button size="lg" disabled={working} onClick={() => attempt(async () => ({ passkey: (await askPasskey(methods.passkey)).kek }))}>
          {working ? <Spinner data-icon="inline-start" /> : <FingerprintIcon data-icon="inline-start" />}
          {action} with Face ID
        </Button>
      )}
      {methods?.password && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            void attempt(async () => ({ password }))
          }}
        >
          <FieldGroup>
            <Field data-invalid={!!error || undefined}>
              <FieldLabel htmlFor="unlock-password" className="sr-only">
                Password
              </FieldLabel>
              <Input
                id="unlock-password"
                type="password"
                autoComplete="current-password"
                placeholder="Password"
                value={password}
                aria-invalid={!!error || undefined}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          </FieldGroup>
          <Button type="submit" variant={methods.passkey ? "outline" : "default"} disabled={!password || working}>
            <LockKeyholeIcon data-icon="inline-start" />
            {action} with password
          </Button>
        </form>
      )}
      {error && <FieldError>{error}</FieldError>}
    </div>
  )
}
