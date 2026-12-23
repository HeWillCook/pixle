import type { MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, LogIn } from 'lucide-react'
import type { ConnectError } from '../../game/client-state'
import { studioSprites } from '../../scene/studio/sprites'
import { StudioSprite } from '../play/StudioSprite'
import { Button } from '../ui'

/** What the easel shows when the door stays shut: locked, never existed, or packed up. */
export function RoomErrorFace({ error, joinCode, closedByHost, hostName, onSignIn, onExit }: {
  error: ConnectError
  joinCode: string
  closedByHost: boolean
  hostName: string
  onSignIn: () => void
  onExit: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  return (
    <>
      {error === 'unauthorized' && (
        <div
          data-testid="room-error-unauthorized"
          className="room-board__card flex flex-col items-center gap-4 text-center"
        >
          <div className="pp-chip flex items-center justify-center p-2">
            <StudioSprite sprite={studioSprites.errorLocked} scale={3} />
          </div>
          <div className="space-y-1">
            <h1 className="text-2xl uppercase text-[var(--sunset-2)]">
              Private Studio Room — Sign In Required
            </h1>
            <p className="text-base text-muted-foreground">
              Invite room <span className="text-[var(--sunset-1)]">{joinCode}</span> is locked behind the studio door.
              Sign in with your account to pull up a stool.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button
              type="button"
              data-testid="room-error-sign-in"
              onClick={onSignIn}
              className="pp-btn px-5 text-lg uppercase"
            >
              <LogIn className="mr-2 h-4 w-4" aria-hidden />
              Sign in to join
            </Button>
            <Link
              to="/party"
              data-testid="room-exit"
              onClick={onExit}
              className="pp-chip inline-flex h-10 items-center justify-center gap-1.5 px-4 text-base uppercase hover:bg-secondary"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden />
              Back to the studio
            </Link>
          </div>
        </div>
      )}

      {error === 'not_found' && (
        <div
          data-testid="room-error-not-found"
          className="room-board__card flex flex-col items-center gap-4 text-center"
        >
          <div className="pp-chip flex items-center justify-center p-2">
            <StudioSprite sprite={studioSprites.errorNotFound} scale={3} />
          </div>
          <div className="space-y-1">
            <h1 className="text-2xl uppercase text-[var(--sunset-2)]">
              Easel Not Found
            </h1>
            <p className="text-base text-muted-foreground">
              No studio easel exists for code <span className="text-[var(--sunset-3)]">{joinCode}</span>.
              Check the ticket code or head back to the studio.
            </p>
          </div>
          <Link
            to="/party"
            data-testid="room-exit"
            onClick={onExit}
            className="pp-btn inline-flex h-10 items-center justify-center gap-1.5 px-5 text-lg uppercase"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back to the studio
          </Link>
        </div>
      )}

      {error === 'closed' && (
        <div
          data-testid="room-error-closed"
          className="room-board__card flex flex-col items-center gap-4 text-center"
        >
          <div className="pp-chip flex items-center justify-center p-2">
            <StudioSprite sprite={studioSprites.errorClosed} scale={3} />
          </div>
          <div className="space-y-1">
            <h1 className="text-2xl uppercase text-[var(--sunset-2)]">
              {closedByHost ? `${hostName} packed up this room` : 'This Room Has Closed'}
            </h1>
            <p className="text-base text-muted-foreground">
              Room <span className="text-[var(--sunset-1)]">{joinCode}</span> is gone. Head
              back to the studio to join another easel or set up a new one.
            </p>
          </div>
          <Link
            to="/party"
            data-testid="room-exit"
            onClick={onExit}
            className="pp-btn inline-flex h-10 items-center justify-center gap-1.5 px-5 text-lg uppercase"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back to the studio
          </Link>
        </div>
      )}
    </>
  )
}
