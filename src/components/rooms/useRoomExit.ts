import { useCallback, useEffect, useRef, type MouseEvent } from 'react'
import { useBlocker, useNavigate } from 'react-router-dom'
import { requestVerticalSceneTransition } from '../porch/VerticalSceneTransition'
import { isPrimaryClick, SCENE_NAV_EVENT, type SceneNavKind } from '../porch/returnFlag'
import { useStudioWorld } from '../studio/StudioWorld'

/** Every way out of a room plays its camera move first: the exit link, browser Back, and the nav bar. */
export function useRoomExit(): { onRoomExitClick: (event: MouseEvent<HTMLAnchorElement>) => void } {
  const world = useStudioWorld()
  const navigate = useNavigate()
  // Room -> studio: the camera pulls back out of the easel with the room still registered to it, then the studio
  // takes over. Browser back is the same move: block the pop, play it, and let it through when it lands.
  // `exitingRef` is the exit being under way (a second Back or click during it is swallowed); `landingRef` is set only for the one
  // navigation that finishes it, which the blocker must let through.
  const exitingRef = useRef(false)
  const landingRef = useRef(false)
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    !landingRef.current && currentLocation.pathname.startsWith('/r/') && nextLocation.pathname === '/party')
  const leavingUpRef = useRef(false)

  const goStudio = useCallback(() => {
    if (exitingRef.current) return
    exitingRef.current = true
    world.leave('/party', () => { landingRef.current = true })
  }, [world])

  useEffect(() => {
    if (blocker.state !== 'blocked') return
    blocker.reset()
    goStudio()
  }, [blocker, goStudio])

  const onRoomExitClick = useCallback((event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPrimaryClick(event)) return
    event.preventDefault()
    goStudio()
  }, [goStudio])

  // Room -> porch / scores / gallery / settings: rise through the floor to /home first,
  // then let the porch chain into its own zoom (no hard cut).
  const goUpstairsFromRoom = useCallback((kind: Exclude<SceneNavKind, 'party'>, path: string) => {
    if (leavingUpRef.current) return
    leavingUpRef.current = true
    const followup = kind === 'porch' ? undefined : { kind, path }
    if (requestVerticalSceneTransition({ source: 'room', target: 'porch', direction: 'up', path: '/home', ...(followup ? { followup } : {}) })) return
    navigate(kind === 'porch' ? path : '/home')
  }, [navigate])

  useEffect(() => {
    const onSceneNav = (event: Event) => {
      const detail = (event as CustomEvent<{ kind: SceneNavKind; path: string }>).detail
      if (!detail || detail.kind === 'signin') return
      event.preventDefault()
      if (detail.kind === 'party') {
        goStudio()
        return
      }
      goUpstairsFromRoom(detail.kind, detail.path)
    }
    window.addEventListener(SCENE_NAV_EVENT, onSceneNav)
    return () => window.removeEventListener(SCENE_NAV_EVENT, onSceneNav)
  }, [goStudio, goUpstairsFromRoom])

  return { onRoomExitClick }
}
