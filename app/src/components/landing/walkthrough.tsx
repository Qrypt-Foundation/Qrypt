import { useRef, useState, type CSSProperties } from "react"
import { motion, useMotionValueEvent, type MotionStyle, useScroll, useTransform } from "motion/react"
import { HeroCopy } from "@/components/landing/hero"
import { Phone } from "@/components/landing/phone"
import { SCREENS, type ScreenId } from "@/components/landing/screens"

type StepId = Exclude<ScreenId, "home">

interface Step {
  id: StepId
  title: string
  body: string
}

export const STEPS = [
  { id: "unlock", title: "Opens with your face.", body: "Unlock with a passkey or a password. Your key stays encrypted on this device." },
  { id: "send", title: "Send in two taps.", body: "Type an amount, paste an address, confirm." },
  { id: "swap", title: "Swaps never half‑happen.", body: "If the price moves past your limit, the whole swap is undone." },
  { id: "receive", title: "Get paid with a QR code.", body: "Show your code and anyone can scan it to pay you." },
  { id: "recover", title: "Lose your phone, not your money.", body: "Your 24-word recovery phrase or a passkey opens the same wallet on a new device." },
] as const satisfies readonly Step[]

/** The pinned scene is one hero segment plus one per step. */
const SEGMENTS = STEPS.length + 1

/** The hero copy is fully faded once the handoff reaches 1 / 2.4 (see hero-handoff in index.css). */
const HERO_FADED_AT = 1 / 2.4

type Stage = "hero" | "handoff" | StepId

function stageAt(progress: number): Stage {
  const segment = progress * SEGMENTS
  if (segment < 1) return segment < HERO_FADED_AT ? "hero" : "handoff"
  return STEPS[Math.min(Math.floor(segment) - 1, STEPS.length - 1)].id
}

const screenAt = (stage: Stage): ScreenId => (stage === "hero" || stage === "handoff" ? "home" : stage)

const ALL_SCREENS = Object.keys(SCREENS) as ScreenId[]

/**
 * On wide screens that allow motion (the `pinned` variant) a sticky stage holds the hero, one phone and the step copy,
 * and scroll progress picks what shows. Everywhere else the hero is a normal block and every step stacks with its own phone.
 */
export function Walkthrough() {
  const scene = useRef<HTMLElement>(null)
  const { scrollYProgress } = useScroll({ target: scene, offset: ["start start", "end end"] })
  const handoff = useTransform(scrollYProgress, [0, 1 / SEGMENTS], [0, 1])
  const handoffVar = { "--handoff": handoff } as MotionStyle
  const stage = useTransform(scrollYProgress, stageAt)
  const [current, setCurrent] = useState<Stage>("hero")
  useMotionValueEvent(stage, "change", setCurrent)

  return (
    <section
      ref={scene}
      style={{ "--segments": SEGMENTS } as CSSProperties}
      className="relative -mt-14 pinned:h-[calc(var(--segments)*100svh)]"
    >
      <div className="relative pinned:sticky pinned:top-0 pinned:h-svh pinned:overflow-hidden">
        <motion.div
          style={handoffVar}
          data-gone={current !== "hero"}
          className="flex min-h-svh flex-col items-center justify-center gap-6 px-6 pt-20 pb-16 text-center pinned:absolute pinned:inset-0 pinned:min-h-0 pinned:pb-28 pinned:hero-handoff pinned:data-[gone=true]:invisible"
        >
          <HeroCopy />
        </motion.div>
        <div className="pointer-events-none absolute inset-0 hidden pinned:block">
          <div className="absolute inset-0 flex items-center justify-center [--peek:112px] [--ph:min(620px,78svh)]">
            <motion.div style={handoffVar} className="phone-handoff">
              <div className="motion-safe:animate-peek">
                <Phone active={screenAt(current)} screens={ALL_SCREENS} />
              </div>
            </motion.div>
          </div>
          <div className="absolute inset-0 mx-auto flex max-w-6xl items-center px-6">
            <div className="grid max-w-sm xl:max-w-md [&>*]:col-start-1 [&>*]:row-start-1">
              {STEPS.map((step) => (
                <div
                  key={step.id}
                  data-active={current === step.id}
                  inert={current !== step.id}
                  className="flex flex-col gap-4 transition-[opacity,translate] duration-450 ease-out data-[active=false]:translate-y-3 data-[active=false]:opacity-0"
                >
                  <h2 className="text-4xl leading-[1.05] font-semibold tracking-[-0.04em] text-balance">{step.title}</h2>
                  <p className="text-lg text-pretty text-muted-foreground">{step.body}</p>
                </div>
              ))}
            </div>
          </div>
          <div
            aria-hidden
            data-on={current !== "hero" && current !== "handoff"}
            className="absolute inset-0 mx-auto flex max-w-6xl items-center justify-end px-6 transition-opacity duration-450 data-[on=false]:opacity-0"
          >
            <div className="flex flex-col items-center gap-2">
              {STEPS.map((step) => (
                <span
                  key={step.id}
                  data-active={current === step.id}
                  className="size-1.5 rounded-full bg-border transition-[height,background-color] duration-300 data-[active=true]:h-5 data-[active=true]:bg-foreground"
                />
              ))}
            </div>
          </div>
        </div>
      </div>
      <div
        id="wallet"
        className="scroll-mt-14 pinned:absolute pinned:inset-x-0 pinned:top-[calc((var(--segments)-1)*100svh/var(--segments)+2px)]"
      >
        <div className="mx-auto flex max-w-5xl flex-col gap-20 px-6 py-20 pinned:hidden">
          {STEPS.map((step) => (
            <article key={step.id} className="grid gap-10 md:grid-cols-2 md:items-center">
              <div className="flex flex-col gap-4 text-center md:text-left">
                <h2 className="text-4xl leading-[1.05] font-semibold tracking-[-0.04em] text-balance">{step.title}</h2>
                <p className="text-lg text-pretty text-muted-foreground">{step.body}</p>
              </div>
              <div className="flex justify-center [--ph:min(440px,64svh)]">
                <Phone active={step.id} />
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}
