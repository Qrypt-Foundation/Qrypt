import type { Hex } from "viem"
import { lazy, Suspense, useState } from "react"
import { BinaryIcon, SearchIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { LIMITS, REVISIONS, type Revision } from "@/lib/inspect/decode"
import { EXAMPLES, READ_METHODS } from "@/lib/inspect/lookup"
import { VECTORS, type Vector } from "@/lib/inspect/vectors"
import { networkLabel } from "../../../../packages/protocol/src/networks"

const Upgrade = lazy(() => import("./upgrade"))

export type Mode = "lookup" | "raw" | "upgrade"

interface Props {
  mode: Mode
  onMode: (mode: Mode) => void
  hash: string
  onHash: (hash: string) => void
  network:Revision
  onNetwork:(net:Revision)=>void
  onLookup: (hash: string,network?:Revision) => void
  looking: boolean
  lookupError?: string
  revision: Revision
  onRevision: (revision: Revision) => void
  raw: string
  onRaw: (raw: string) => void
  onDecode: (revision: Revision, raw: string, vector?: Vector) => void
  onUpgrade: (raw: Hex, title: string, reveal: boolean) => void
  decodeError?: { message: string; other?: Revision }
}

export function InputPanel(p: Props) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Inspect an EIP-8141 frame transaction</CardTitle>
        <CardDescription>
          Look up a Hegotá or historical Transaction hash or decode raw bytes under an explicit envelope revision. Nothing is signed or broadcast.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs value={p.mode} onValueChange={(v) => p.onMode(v as Mode)}>
          <TabsList className="max-w-full flex-wrap group-data-horizontal/tabs:h-auto">
            <TabsTrigger value="lookup">
              <SearchIcon />
              Transaction hash
            </TabsTrigger>
            <TabsTrigger value="raw">
              <BinaryIcon />
              Raw bytes
            </TabsTrigger>
            <TabsTrigger value="upgrade">Key upgrade</TabsTrigger>
          </TabsList>
          <TabsContent value="upgrade" className="pt-4">
            <Suspense fallback={<Spinner />}><Upgrade onInspect={p.onUpgrade} /></Suspense>
          </TabsContent>
          <TabsContent value="lookup" className="pt-4">
            <Lookup {...p} />
          </TabsContent>
          <TabsContent value="raw" className="pt-4">
            <Raw {...p} />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  )
}

function Lookup({ network,onNetwork,hash, onHash, onLookup, looking, lookupError }: Props) {
  return (
    <div className="flex flex-col gap-5">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onLookup(hash)
        }}
      >
        <FieldGroup>
          <select className="rounded-lg border bg-background p-2" aria-label="Network" value={network} disabled={looking} onChange={e=>onNetwork(e.target.value as Revision)}><option value="hegota">{networkLabel}</option><option value="daisugi">Daisugi · retired</option></select>
          <Field data-invalid={lookupError ? true : undefined}>
            <FieldLabel htmlFor="inspect-hash">Transaction hash</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id="inspect-hash"
                value={hash}
                onChange={(e) => onHash(e.target.value)}
                placeholder="0x… 32-byte hash"
                spellCheck={false}
                autoComplete="off"
                maxLength={80}
                aria-invalid={lookupError ? true : undefined}
                className="font-mono text-xs"
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton type="submit" variant="default" size="sm" disabled={looking || !hash.trim()}>
                  {looking ? <Spinner data-icon="inline-start" /> : <SearchIcon data-icon="inline-start" />}
                  Inspect
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            {lookupError ? (
              <FieldError>{lookupError}</FieldError>
            ) : (
              <FieldDescription>
                Read-only: {READ_METHODS.join(", ")} against the selected RPC after a chain ID and genesis check.
              </FieldDescription>
            )}
          </Field>
        </FieldGroup>
      </form>
      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-muted-foreground">Public transactions</span>
        <ItemGroup className="grid gap-2 sm:grid-cols-2">
          {EXAMPLES.map((ex) => (
            <Item
              key={ex.hash}
              variant="outline"
              size="sm"
              render={
                <button
                  type="button"
                  disabled={looking}
                  onClick={() => {
                    onHash(ex.hash)
                    onLookup(ex.hash, ex.network)
                  }}
                />
              }
              className="text-left hover:bg-muted/50"
            >
              <ItemContent>
                <ItemTitle>{ex.label}</ItemTitle>
                <ItemDescription>{ex.description}</ItemDescription>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {ex.hash.slice(0, 14)}…{ex.hash.slice(-8)}
                </span>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </div>
    </div>
  )
}

function Raw({ revision, onRevision, raw, onRaw, onDecode, decodeError }: Props) {
  const [vector, setVector] = useState<Vector>()
  const chars = raw.replace(/\s+/g, "").replace(/^0x/i, "").length
  const over = chars / 2 > LIMITS.rawBytes
  return (
    <div className="flex flex-col gap-5">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          onDecode(revision, raw, vector?.raw === raw.trim() && vector.revision === revision ? vector : undefined)
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel>Envelope revision</FieldLabel>
            <ToggleGroup
              variant="outline"
              value={[revision]}
              onValueChange={(v) => v[0] && onRevision(v[0] as Revision)}
              className="flex-wrap"
            >
              {(Object.keys(REVISIONS) as Revision[]).map((r) => (
                <ToggleGroupItem key={r} value={r} aria-label={`${REVISIONS[r].label} envelope`}>
                  {REVISIONS[r].label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <FieldDescription>
              <span className="font-mono">{REVISIONS[revision].envelope}</span>. {REVISIONS[revision].summary} Both revisions use
              type 0x06, so the page never guesses.
            </FieldDescription>
          </Field>
          <Field data-invalid={decodeError || over ? true : undefined}>
            <FieldLabel htmlFor="inspect-raw">Raw transaction</FieldLabel>
            <Textarea
              id="inspect-raw"
              value={raw}
              onChange={(e) => {
                onRaw(e.target.value)
                setVector(undefined)
              }}
              placeholder="0x06…"
              spellCheck={false}
              autoComplete="off"
              maxLength={LIMITS.inputChars}
              rows={5}
              aria-invalid={decodeError || over ? true : undefined}
              className="max-h-56 overflow-y-auto font-mono text-xs break-all"
            />
            {decodeError ? (
              <FieldError>
                {decodeError.message}
                {decodeError.other && (
                  <>
                    {" "}
                    These bytes do decode as {REVISIONS[decodeError.other].label}.{" "}
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      className="h-auto p-0"
                      onClick={() => {
                        onRevision(decodeError.other!)
                        onDecode(decodeError.other!, raw)
                      }}
                    >
                      Decode as {REVISIONS[decodeError.other].label}
                    </Button>
                  </>
                )}
              </FieldError>
            ) : (
              <FieldDescription>
                {chars ? `${Math.floor(chars / 2).toLocaleString()} bytes. ` : ""}Up to {(LIMITS.rawBytes / 1024).toFixed(0)} KiB and{" "}
                {LIMITS.frames} frames. Parsed in this browser only.
              </FieldDescription>
            )}
          </Field>
          <Button type="submit" className="self-start" disabled={!raw.trim() || over}>
            <BinaryIcon data-icon="inline-start" />
            Decode as {REVISIONS[revision].label}
          </Button>
        </FieldGroup>
      </form>
      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-muted-foreground">Bundled vectors</span>
        <ItemGroup className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {VECTORS.map((v) => (
            <Item
              key={v.id}
              variant="outline"
              size="sm"
              render={
                <button
                  type="button"
                  onClick={() => {
                    setVector(v)
                    onRevision(v.revision)
                    onRaw(v.raw)
                    onDecode(v.revision, v.raw, v)
                  }}
                />
              }
              className="text-left hover:bg-muted/50"
            >
              <ItemContent>
                <ItemTitle>
                  <span className="text-xs text-muted-foreground">{REVISIONS[v.revision].label}</span>
                  {v.label}
                </ItemTitle>
                <ItemDescription>{v.description}</ItemDescription>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </div>
    </div>
  )
}
