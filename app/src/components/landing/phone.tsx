import { SCREEN_LABELS, SCREENS, type ScreenId } from "@/components/landing/screens"
import { cn } from "@/lib/utils"

/**
 * An illustration of the wallet. Sized by --ph (its height); every length inside is in em, so the whole screen scales
 * with it. Screens listed in `screens` all stay mounted and crossfade; the rest of the page gets one.
 */
export function Phone({ active, screens = [active], className }: { active: ScreenId; screens?: readonly ScreenId[]; className?: string }) {
  return (
    <div
      role="img"
      aria-label={SCREEN_LABELS[active]}
      className={cn(
        "relative aspect-[300/620] h-(--ph) rounded-[4.2em] bg-foreground p-[0.8em] text-[length:calc(var(--ph)/48)] shadow-2xl ring-1 ring-foreground/20",
        className
      )}
    >
      <div aria-hidden className="relative size-full overflow-hidden rounded-[3.5em] bg-card text-card-foreground">
        <span className="absolute top-[0.8em] left-1/2 z-10 h-[2em] w-[7em] -translate-x-1/2 rounded-full bg-foreground" />
        {screens.map((id) => {
          const Screen = SCREENS[id]
          return (
            <div
              key={id}
              data-active={id === active}
              className="absolute inset-0 flex flex-col px-[1.5em] pt-[4em] pb-[1.5em] transition-[opacity,scale] duration-400 ease-out data-[active=false]:scale-[0.97] data-[active=false]:opacity-0"
            >
              <Screen />
            </div>
          )
        })}
      </div>
    </div>
  )
}
