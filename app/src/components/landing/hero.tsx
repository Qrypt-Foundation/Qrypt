import type { CSSProperties } from "react"
import { ArrowRightIcon } from "lucide-react"
import { GatheringMark } from "@/components/brand/gathering-mark"
import { Button } from "@/components/ui/button"

/** The copy fades up in sequence once the mark has mostly gathered. */
const rise = (step: number): CSSProperties => ({ animationDelay: `${900 + step * 150}ms` })

export function HeroCopy() {
  return (
    <>
      <GatheringMark className="size-[110px] text-foreground lg:size-[150px]" />
      <h1 className="max-w-3xl text-4xl leading-[1.02] font-semibold tracking-[-0.04em] text-balance motion-safe:animate-rise sm:text-5xl lg:text-6xl" style={rise(0)}>
        The Ethereum wallet for the quantum era.
      </h1>
      <p className="max-w-xl text-lg text-pretty text-muted-foreground motion-safe:animate-rise" style={rise(1)}>
        Send, swap and get paid. Every payment is signed with post-quantum cryptography.
      </p>
      <div className="motion-safe:animate-rise" style={rise(2)}>
        <Button size="lg" className="h-11 px-5 text-base" nativeButton={false} render={<a href="/app" />}>
          Create a wallet
          <ArrowRightIcon data-icon="inline-end" />
        </Button>
      </div>
      <p className="text-sm text-muted-foreground motion-safe:animate-rise" style={rise(3)}>
        Free · testnet for now
      </p>
    </>
  )
}
