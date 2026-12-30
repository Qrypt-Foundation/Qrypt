import { useState } from "react"
import { UploadIcon } from "lucide-react"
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
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import {
  ProtectionChoice,
  type Protection,
} from "@/components/vault/protection-choice"
import { checkedPhrase } from "@/lib/hegota/phrase"

/** Restore with the 24 words: validates them here, asks how this device unlocks the wallet, then hands both on. */
export function PhraseRestoreDialog({
  open,
  onOpenChange,
  onRestore,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onRestore: (phrase: string, protection: Protection) => Promise<void>
}) {
  const [text, setText] = useState("")
  const [phrase, setPhrase] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [working, setWorking] = useState(false)

  const next = () => {
    try {
      setPhrase(checkedPhrase(text))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  /** Closing drops the words from memory. */
  const finish = () => {
    setText("")
    setPhrase(null)
    setError(null)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !working && finish()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Restore with your recovery phrase</DialogTitle>
          <DialogDescription>
            Your 24 words open every account you made from them. Qrypt then
            moves each account to a fresh key before you can pay.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <Field data-invalid={!!error || undefined}>
            <FieldLabel htmlFor="restore-phrase">Recovery phrase</FieldLabel>
            <Textarea
              id="restore-phrase"
              rows={4}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={!!phrase}
              aria-invalid={!!error || undefined}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            {error ? (
              <FieldError>{error}</FieldError>
            ) : (
              <FieldDescription>
                24 words, separated by spaces.
              </FieldDescription>
            )}
          </Field>
        </FieldGroup>
        {phrase && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">
              How should this device unlock the restored wallet?
            </p>
            <ProtectionChoice
              action="Restore"
              onChosen={async (p) => {
                setWorking(true)
                try {
                  await onRestore(phrase, p)
                  finish()
                } catch (e) {
                  setError((e as Error).message)
                  setPhrase(null)
                } finally {
                  setWorking(false)
                }
              }}
            />
            {working && (
              <p
                role="status"
                className="flex items-center gap-2 text-sm text-muted-foreground"
              >
                <Spinner />
                Looking for your accounts. This takes a minute.
              </p>
            )}
          </div>
        )}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={working} />}>
            Cancel
          </DialogClose>
          {!phrase && (
            <Button disabled={!text.trim()} onClick={next}>
              <UploadIcon data-icon="inline-start" />
              Continue
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
