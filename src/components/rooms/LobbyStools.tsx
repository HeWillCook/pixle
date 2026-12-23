import { studioSprites } from '../../scene/studio/sprites'
import { orderRoster } from '../game/PlayersPanel'
import { StudioSprite } from '../play/StudioSprite'

/** Who is waiting in a room's lobby, one stool each, host first. */
export function LobbyStools({ roster, hostId, youId }: { roster: { userId: string; name: string }[]; hostId?: string; youId?: string | null }) {
  return (
    <ul className="room-lobby-stools" aria-label="Connected players">
      {orderRoster(roster, hostId).map((player) => (
        <li
          key={player.userId}
          data-testid="lobby-stool"
          className="room-lobby-stool"
        >
          <span className="room-lobby-stool__sprite" aria-hidden="true">
            <StudioSprite sprite={studioSprites.stool} scale={3} />
          </span>
          <span className="room-lobby-stool__name">{player.name}</span>
          {(player.userId === hostId || player.userId === youId) && (
            <span className="room-lobby-stool__tags">
              {[player.userId === hostId && 'host', player.userId === youId && 'you'].filter(Boolean).join(' · ')}
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}
