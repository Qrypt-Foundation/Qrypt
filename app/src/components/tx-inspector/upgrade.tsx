import { useState } from "react"
import type { Hex } from "viem"
import { ArrowRightIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  agileIdentity,
  readState,
} from "../../../../packages/protocol/src/agile/account"
import { OfflineLedger } from "../../../../packages/protocol/src/agile/ledger"
import fixture from "../../../../packages/protocol/src/agile/fixtures/harness-migration.json"

const stages = [
  [
    "migration-first",
    "Activate",
    "Deploy the account and pay with leanSPHINCS. Creation and approval each advance the nonce.",
  ],
  [
    "migration-repeat",
    "Pay again",
    "A second leanSPHINCS payment uses the deployed account.",
  ],
  [
    "migration-bad-possession",
    "Bad proof",
    "The existing key signs, but the replacement key fails its possession check. The nonce advances and the old key stays active.",
  ],
  [
    "migration-migrate",
    "Switch key",
    "Both keys authorize the transition. The Falcon commitment replaces the old authority permanently.",
  ],
  [
    "migration-new-falcon-key",
    "Pay with Falcon",
    "The account checks a Falcon-512 signature and public key witness. The address and runtime are unchanged.",
  ],
] as const

function replay(index: number) {
  const id = agileIdentity(fixture.leanKey as Hex, BigInt(fixture.chain))
  if (
    id.address.toLowerCase() !== fixture.sender.toLowerCase() ||
    id.runtimeHash !== fixture.runtimeHash
  )
    throw Error("Account fixture changed")
  const ledger = new OfflineLedger(id)
  return stages
    .slice(0, index + 1)
    .map(([name]) => {
      const raw = fixture.steps[name].raw as Hex
      const result = ledger.submit(raw)
      if (!result.included) throw Error(result.reason)
      const state = readState(id, ledger.observe())
      return { raw, state, failed: result.failed.length > 0 }
    })
    .at(-1)!
}

export default function Upgrade({
  onInspect,
}: {
  onInspect: (raw: Hex, title: string, reveal: boolean) => void
}) {
  const [index, setIndex] = useState(0)
  const [step, setStep] = useState(() => replay(0))
  const [error, setError] = useState("")
  const choose = (i: number, reveal = false) => {
    try {
      const next = replay(i)
      setStep(next)
      setIndex(i)
      setError("")
      onInspect(next.raw, stages[i][1], reveal)
    } catch {
      setError("Unable to verify the bundled upgrade sequence.")
    }
  }
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">One address, two signature schemes</h2>
        <Badge variant="outline">Offline · chain 31337</Badge>
      </div>
      <p className="text-sm text-muted-foreground">
        Replay five signed test transactions in a local model. Only accounts
        created with this experimental template can switch. Existing Daisugi
        wallets stay unchanged. Never fund this public test address.
      </p>
      <div className="grid gap-2 sm:grid-cols-5">
        {stages.map(([name, label], i) => (
          <Button
            key={name}
            aria-pressed={i === index}
            variant={i === index ? "default" : "outline"}
            onClick={() => choose(i)}
          >
            {i + 1}. {label}
          </Button>
        ))}
      </div>
      <div
        className="grid gap-3 rounded-lg border p-4 text-sm"
        aria-live="polite"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={step.failed ? "destructive" : "success"}>
            {step.failed ? "Key change refused" : "Signature checks passed"}
          </Badge>
          <span className="font-medium">
            {step.state.kind === "falcon"
              ? "Falcon-512 active"
              : "leanSPHINCS active"}
          </span>
          <span className="text-muted-foreground">
            Nonce {String(step.state.nonce)}
          </span>
        </div>
        <code className="break-all">{fixture.sender}</code>
        <p>{stages[index][2]}</p>
        <Button
          className="w-fit"
          variant="outline"
          onClick={() => choose(index, true)}
        >
          Inspect this step <ArrowRightIcon />
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
