import { useState } from "react"
import { ArrowLeftIcon, CheckIcon, TriangleAlertIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { generatePhrase } from "@/lib/hegota/phrase"

/** Three distinct word positions, in order, that the user must type back. */
function pickPositions() {
  const positions = new Set<number>()
  const values = crypto.getRandomValues(new Uint32Array(32))
  for (const v of values) {
    positions.add(v % 24)
    if (positions.size === 3) break
  }
  return [...positions].sort((a, b) => a - b)
}

export function PhraseWords({ phrase }: { phrase: string }) {
  return (
    <ol
      aria-label="Recovery phrase"
      className="grid grid-cols-2 gap-2 sm:grid-cols-3"
    >
      {phrase.split(" ").map((word, i) => (
        <li
          key={i}
          className="flex items-center gap-2 rounded-lg bg-muted px-2.5 py-1.5 font-mono text-sm"
        >
          <span
            aria-hidden
            className="w-5 text-right text-xs text-muted-foreground tabular-nums"
          >
            {i + 1}
          </span>
          <span>{word}</span>
        </li>
      ))}
    </ol>
  )
}

/**
 * A new recovery phrase, shown once and then checked: the user types three of its words back before the wallet may use it.
 * The phrase lives only in this component until `onConfirmed` hands it on.
 */
export function PhraseSetup({
  onConfirmed,
  onCancel,
  confirmLabel = "Continue",
}: {
  onConfirmed: (phrase: string) => void
  onCancel?: () => void
  confirmLabel?: string
}) {
  const [phrase] = useState(generatePhrase)
  const [positions] = useState(pickPositions)
  const [stage, setStage] = useState<"show" | "verify">("show")
  const [typed, setTyped] = useState<string[]>(["", "", ""])
  const [wrong, setWrong] = useState(false)
  const words = phrase.split(" ")

  if (stage === "show")
    return (
      <div className="flex flex-col gap-4">
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>Write down these 24 words</AlertTitle>
          <AlertDescription>
            They are the only way to get this wallet back. Keep them on paper,
            away from screens and cloud notes. Anyone who has them controls
            your account, and Qrypt cannot recover them for you.
          </AlertDescription>
        </Alert>
        <PhraseWords phrase={phrase} />
        <Button size="lg" onClick={() => setStage("verify")}>
          I wrote them down
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    )

  const ready = typed.every((t) => t.trim().length > 0)
  const check = () => {
    const ok = positions.every(
      (p, i) => typed[i].trim().toLowerCase() === words[p]
    )
    if (ok) onConfirmed(phrase)
    else setWrong(true)
  }
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) check()
      }}
    >
      <FieldGroup>
        {positions.map((p, i) => (
          <Field key={p} data-invalid={wrong || undefined}>
            <FieldLabel htmlFor={"phrase-word-" + p}>Word {p + 1}</FieldLabel>
            <Input
              id={"phrase-word-" + p}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={wrong || undefined}
              value={typed[i]}
              onChange={(e) => {
                setWrong(false)
                setTyped(typed.map((t, j) => (j === i ? e.target.value : t)))
              }}
            />
          </Field>
        ))}
        {wrong ? (
          <FieldError>
            One of those words is not right. Check your notes, or go back and
            read the words again.
          </FieldError>
        ) : (
          <FieldDescription>
            Type the words you wrote down at these positions to prove you have
            them.
          </FieldDescription>
        )}
      </FieldGroup>
      <Button type="submit" size="lg" disabled={!ready}>
        <CheckIcon data-icon="inline-start" />
        {confirmLabel}
      </Button>
      <Button
        type="button"
        variant="ghost"
        onClick={() => {
          setWrong(false)
          setTyped(["", "", ""])
          setStage("show")
        }}
      >
        <ArrowLeftIcon data-icon="inline-start" />
        Show the words again
      </Button>
    </form>
  )
}
