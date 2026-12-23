import { useState, type MouseEvent, type ReactNode, type Ref } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, ChevronDown, Copy, FastForward, Trash2 } from 'lucide-react'
import { DeleteRoomDialog } from '../game/DeleteRoomButton'
import { useCopyLink } from '../game/InvitePlank'
import { MuteButton } from '../game/MuteButton'
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui'

function InviteBadge({ code }: { code: string }) {
  const { label, copy } = useCopyLink(code)
  return (
    <div className="room-invite-ticket">
      <span
        data-testid="room-code"
        className="room-invite-ticket__code uppercase"
        aria-label={`Room code ${code}`}
      >
        {code}
      </span>
      <button
        type="button"
        className="room-invite-ticket__copy inline-flex cursor-pointer items-center gap-1.5 text-base uppercase"
        data-testid="copy-room-link"
        onClick={() => void copy()}
      >
        <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span aria-live="polite">{label}</span>
      </button>
    </div>
  )
}

/** The host's menu: an optional "move things along" action, and packing the room up. */
export function RoomHostMenu({ joinCode, skip }: { joinCode: string; skip?: { label: string; onClick: () => void } }) {
  const [deleteOpen, setDeleteOpen] = useState(false)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="host-menu-button"
              className="pp-chip h-8 gap-1 px-2.5 text-base uppercase text-foreground hover:bg-secondary"
            >
              Host
              <ChevronDown className="h-3.5 w-3.5" aria-hidden />
            </Button>
          }
        />
        <DropdownMenuContent side="bottom" align="end" sideOffset={6} className="min-w-[10.5rem]">
          {skip && (
            <>
              <DropdownMenuItem
                data-testid="host-next-button"
                onClick={skip.onClick}
                className="cursor-pointer gap-2 text-base uppercase"
              >
                <FastForward className="h-3.5 w-3.5 text-[var(--sunset-1)]" aria-hidden />
                {skip.label}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem
            variant="destructive"
            data-testid="delete-room-button"
            onClick={() => setDeleteOpen(true)}
            className="pp-danger cursor-pointer gap-2 text-base uppercase"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
            Pack up
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DeleteRoomDialog joinCode={joinCode} open={deleteOpen} onOpenChange={setDeleteOpen} />
    </>
  )
}

/**
 * The ticket stub above the easel, in every state: the way back, the invite code and link, the room's name, and the
 * host's and sound controls. The room page starts below the nav (see `.room-play`), so none of it sits under it.
 */
export function RoomTopBar({ barRef, code, name, onExit, muted, onToggleMute, controls }: {
  barRef?: Ref<HTMLDivElement>
  code: string
  name: string | null
  onExit: (event: MouseEvent<HTMLAnchorElement>) => void
  muted: boolean
  onToggleMute: () => void
  controls?: ReactNode
}) {
  return (
    <div ref={barRef} data-testid="room-top-bar" className="room-top-bar">
      <span className="room-top-bar__pin" aria-hidden="true" />
      <Link
        to="/party"
        data-testid="room-exit"
        onClick={onExit}
        className="room-top-bar__exit pp-chip inline-flex items-center gap-1.5 text-base uppercase tracking-wider hover:bg-secondary"
      >
        <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden />
        <span><span className="room-top-bar__exit-long">Back to the </span>studio</span>
      </Link>
      <div className="room-top-bar__who">
        <InviteBadge code={code} />
        {name ? (
          <span data-testid="room-name" className="room-top-bar__name">
            {name}
          </span>
        ) : (
          <span className="room-top-bar__name">Studio room</span>
        )}
      </div>
      <div className="room-top-bar__controls">
        <div className="flex items-center gap-2 text-base">
          {controls}
          <MuteButton muted={muted} onToggle={onToggleMute} />
        </div>
      </div>
    </div>
  )
}
