import { CryoArt } from "./corner-cryo"
import { ScratchpadArt } from "./corner-scratchpad"
import { Scene } from "./scene"

const illustrations = { cryo: CryoArt, scratchpad: ScratchpadArt }

export function CornerScene({ kind, className = "" }: { kind: keyof typeof illustrations; className?: string }) {
  const Illustration = illustrations[kind]
  return (
    <Scene className={`corner-scene ${className}`} data-corner={kind}>
      <svg viewBox="0 0 216 120" focusable="false" width="100%" fill="none" stroke="var(--rh-ink)"
        strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
        <Illustration />
      </svg>
    </Scene>
  )
}
