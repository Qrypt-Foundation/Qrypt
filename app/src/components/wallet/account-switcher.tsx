import type { ReactElement } from "react"
import { CheckIcon, FingerprintIcon, FlaskConicalIcon, KeyRoundIcon, MaximizeIcon, PlusIcon, Trash2Icon } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { toast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"
import type { AccountMenu } from "@/lib/wallet/shell"

export function AccountAvatar({ n, className }: { n: number; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("grid size-5 shrink-0 place-items-center rounded-full bg-foreground text-[0.625rem] font-semibold text-background", className)}
    >
      {n}
    </span>
  )
}

/** One menu for switching, adding, restoring, removing and leaving accounts. Each placement supplies its own trigger. */
export function AccountSwitcher({
  menu,
  trigger,
  align = "start",
}: {
  menu: AccountMenu
  trigger: ReactElement
  align?: "start" | "center" | "end"
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={trigger} />
      <DropdownMenuContent align={align} className="min-w-72">
        {menu.saved.length > 0 && (
          <DropdownMenuGroup>
            <DropdownMenuLabel>Accounts on this device</DropdownMenuLabel>
            {menu.saved.map((n) =>
              n === menu.current ? (
                <DropdownMenuItem key={n}>
                  <AccountAvatar n={n} />
                  Account {n}
                  <CheckIcon className="ml-auto" />
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem key={n} render={<a href={menu.accountHref(n)} onClick={menu.leave} />}>
                  <AccountAvatar n={n} className="bg-muted text-muted-foreground" />
                  Account {n}
                </DropdownMenuItem>
              )
            )}
            {menu.add && (
              <DropdownMenuItem
                onClick={() =>
                  void menu.add!().catch((e: Error) =>
                    toast.add({ type: "error", title: "Could not add an account", description: e.message })
                  )
                }
              >
                <PlusIcon />
                Add account
                <span className="ml-auto text-xs text-muted-foreground">Same phrase</span>
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        )}
        {menu.saved.length > 0 && <DropdownMenuSeparator />}
        {menu.recovery && (
          <>
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => menu.recovery!.open("phrase")}>
                <KeyRoundIcon />
                Restore with recovery phrase
              </DropdownMenuItem>
              {menu.recovery.passkey && (
                <DropdownMenuItem onClick={() => menu.recovery!.open("passkey")}>
                  <FingerprintIcon />
                  Recover with passkey
                </DropdownMenuItem>
              )}
              {menu.recovery.remove && (
                <DropdownMenuItem variant="destructive" onClick={() => menu.recovery!.open("remove")}>
                  <Trash2Icon />
                  Remove this wallet from this device
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuGroup>
          {menu.fullWalletHref && (
            <DropdownMenuItem render={<a href={menu.fullWalletHref} />}>
              <MaximizeIcon />
              Open full wallet
            </DropdownMenuItem>
          )}
          <DropdownMenuItem render={<a href={menu.archiveHref} onClick={menu.leave} />}>{menu.archive?"Open Hegotá":"Daisugi backups"}</DropdownMenuItem>
          <DropdownMenuItem render={<a href={menu.falconHref} onClick={menu.leave} />}>
            <FlaskConicalIcon />
            Falcon archive
            <span className="ml-auto text-xs text-muted-foreground">Separate wallet</span>
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
