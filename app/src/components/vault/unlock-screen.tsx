import type { ReactNode } from "react"
import { LogoMark } from "@/components/brand/logo"
import type { VaultApi } from "@/lib/vault/core"
import { UnlockForm } from "./unlock-form"

/** The locked wallet. `alternative` holds the ways on for someone who cannot unlock it. */
export function UnlockScreen({ vault, alternative }: { vault: VaultApi; alternative?: ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 p-6 text-center">
      <LogoMark className="size-12" />
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">Welcome back</h1>
        <p className="text-sm text-muted-foreground">Unlock to use your wallet key.</p>
      </div>
      <div className="flex w-full max-w-xs flex-col gap-3">
        <UnlockForm vault={vault} onUnlock={vault.unlock} />
        {alternative}
      </div>
    </div>
  )
}
