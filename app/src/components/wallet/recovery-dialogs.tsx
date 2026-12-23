import { useState } from "react"
import { FingerprintIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import { PhraseRestoreDialog } from "@/components/wallet/phrase-restore-dialog"
import type { Address } from "viem"
import type { WalletDriver } from "@/lib/wallet/driver"
import type { RecoveryAction } from "@/lib/wallet/shell"

/** The dialogs behind the account menu's restore, recover and remove entries, on whichever screen opened them. */
export function RecoveryDialogs({
  driver,
  action,
  close,
  onRestored,
  onRemoved,
}: {
  driver: WalletDriver
  action: RecoveryAction | undefined
  close: () => void
  /** The slot the restore left open. */
  onRestored: (slot: number) => void
  onRemoved: (accounts: Address[]) => void
}) {
  return (
    <>
      <PhraseRestoreDialog
        open={action === "phrase"}
        onOpenChange={(o) => !o && close()}
        onRestore={async (words, protection) => onRestored(await driver.restore(words, protection))}
      />
      <PasskeyRecoverDialog
        open={action === "passkey"}
        close={close}
        onRecover={async () => onRestored(await driver.recover())}
      />
      {driver.remove && (
        <RemoveWalletDialog
          open={action === "remove"}
          close={close}
          removal={action === "remove" ? driver.removal?.() : undefined}
          onRemove={async (agreed) => onRemoved(await driver.remove!(agreed))}
        />
      )}
    </>
  )
}

/** Runs one dialog's action, and holds its progress and error. */
function useAction(close: () => void) {
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return {
    working,
    error,
    dismiss: () => {
      if (working) return
      setError(null)
      close()
    },
    run: async (task: () => Promise<void>) => {
      setWorking(true)
      setError(null)
      try {
        await task()
        close()
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setWorking(false)
      }
    },
  }
}

function Failure({ children }: { children: string }) {
  return (
    <Alert variant="destructive">
      <TriangleAlertIcon />
      <AlertDescription className="break-words">{children}</AlertDescription>
    </Alert>
  )
}

function PasskeyRecoverDialog({
  open,
  close,
  onRecover,
}: {
  open: boolean
  close: () => void
  onRecover: () => Promise<void>
}) {
  const { working, error, dismiss, run } = useAction(close)
  return (
    <Dialog open={open} onOpenChange={(o) => !o && dismiss()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Recover with your passkey</DialogTitle>
          <DialogDescription>
            Your passkey opens the recovery phrases you saved under it and
            brings back their accounts. Qrypt then moves each account to a fresh
            key before you can pay. The passkey also becomes the way to unlock
            them on this device.
          </DialogDescription>
        </DialogHeader>
        {error && <Failure>{error}</Failure>}
        {working && (
          <p role="status" className="text-sm text-muted-foreground">
            Looking for your accounts. This takes a minute.
          </p>
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={working} />}>
            Cancel
          </DialogClose>
          <Button disabled={working} onClick={() => void run(onRecover)}>
            {working ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <FingerprintIcon data-icon="inline-start" />
            )}
            Recover
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const list = (accounts: number[]) =>
  accounts.length > 1
    ? "Accounts " + accounts.slice(0, -1).join(", ") + " and " + accounts.at(-1)
    : "Account " + accounts[0]

function RemoveWalletDialog({
  open,
  close,
  removal: { accounts, warnings } = { accounts: [], warnings: [] },
  onRemove,
}: {
  open: boolean
  close: () => void
  /** Every account of the open wallet's phrase, which go together, and what that leaves undone. */
  removal?: { accounts: number[]; warnings: string[] }
  onRemove: (agreed: string[]) => Promise<void>
}) {
  const { working, error, dismiss, run } = useAction(close)
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && dismiss()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogMedia>
            <Trash2Icon />
          </AlertDialogMedia>
          <AlertDialogTitle>Remove this wallet from this device?</AlertDialogTitle>
          <AlertDialogDescription>
            You need the 24-word recovery phrase to get it back. Without the
            phrase, or a passkey recovery you saved, nobody can open these
            accounts again, and Qrypt cannot either.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <p className="text-sm">
          This deletes {list(accounts)} and the activity list from this device. The
          accounts and their funds stay on the network.
        </p>
        {warnings.map((w) => (
          <Failure key={w}>{w}</Failure>
        ))}
        {error && <Failure>{error}</Failure>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={working}>Keep it</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={working}
            onClick={() => void run(() => onRemove(warnings))}
          >
            {working && <Spinner data-icon="inline-start" />}
            I have my phrase, remove it
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
