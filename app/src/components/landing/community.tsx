import { ArrowUpRightIcon, SendIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { links } from "@/lib/site"

export function Community() {
  return (
    <section id="community" className="scroll-mt-14 px-6 pb-24">
      <div className="mx-auto flex max-w-4xl flex-col items-start gap-8 rounded-3xl border bg-card p-8 text-card-foreground md:flex-row md:items-center md:justify-between md:p-12">
        <div className="flex flex-col gap-4">
          <span aria-hidden className="grid size-12 place-items-center rounded-full bg-[#229ED9] text-white">
            <SendIcon className="size-5 -translate-x-px translate-y-px" />
          </span>
          <h2 className="text-3xl leading-[1.05] font-semibold tracking-[-0.04em] text-balance lg:text-4xl">Join the community.</h2>
          <p className="max-w-md text-lg text-pretty text-muted-foreground">
            Ask questions, share feedback and hear first when Qrypt moves to a new network.
          </p>
        </div>
        <Button size="lg" className="h-11 shrink-0 px-5 text-base" nativeButton={false} render={<a href={links.telegram} target="_blank" rel="noreferrer" />}>
          Join on Telegram
          <ArrowUpRightIcon data-icon="inline-end" />
        </Button>
      </div>
    </section>
  )
}
