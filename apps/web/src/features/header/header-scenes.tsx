import { useId, type ReactNode } from "react"
import { PrepBoard, Spoon, Stew } from "@/components/scenes/header-kitchen"
import { Scene } from "@/components/scenes/scene"

function TableLayer({ name }: { name: "back" | "wine" | "plate" | "menu" | "pencil" | "ink-line" }) {
  return <image data-layer={name} href={`/scenes/header/table/${name}.png`} width="608" height="336" />
}

// Keep hover offsets in the slot's coordinates. Inside each group, three source
// pixels equal one CSS pixel at 200px. The same projection keeps all six layers in register.
function Depth({ plane, children }: { plane: "back" | "middle" | "front"; children: ReactNode }) {
  return (
    <g className={`scene-depth ${plane}`}>
      <g transform="translate(-14 -8) scale(.4)">{children}</g>
    </g>
  )
}

function HeaderArt({ name, back, middle, front }: {
  name: "tabletop" | "kitchen"
  back?: ReactNode
  middle: ReactNode
  front: ReactNode
}) {
  return (
    <Scene className={"header-art " + name}>
      <svg className="rh-art" viewBox="-12 0 240 120" width="100%" focusable="false"
        fill="none" strokeLinecap="round" strokeLinejoin="round">
        <ellipse className="scene-shadow" cx="108" cy="114" rx="93" ry="4" fill="var(--rh-shadow)" />
        <Depth plane="back">
          <TableLayer name="back" />
          {back}
        </Depth>
        <Depth plane="middle">{middle}</Depth>
        <Depth plane="front">{front}</Depth>
      </svg>
    </Scene>
  )
}

function Steam({ transform }: { transform: string }) {
  return (
    <g transform={transform} fill="var(--rh-white)" stroke="#b57343" strokeWidth="2.5">
      <path className="steam-curl" d="M5 0C-15 -14 14 -24 2 -42C25 -25 -5 -17 5 0Z" />
      <path className="steam-curl" d="M39 -5C24 -19 50 -25 36 -38C57 -25 34 -15 39 -5Z" />
    </g>
  )
}

function Recipe() {
  const ink = useId()
  return (
    <>
      <TableLayer name="menu" />
      <clipPath id={ink}>
        {/* The moving edge meets the graphite point in the original pencil layer. */}
        <rect className="recipe-write" x="74" y="192" width="60" height="65" />
      </clipPath>
      <g clipPath={`url(#${ink})`} className="recipe-ink">
        <TableLayer name="ink-line" />
      </g>
      <g className="recipe-write">
        <TableLayer name="pencil" />
      </g>
    </>
  )
}

function Glint({ at }: { at: string }) {
  return (
    <g transform={at}>
      <path className="table-glint" fill="var(--rh-white)" stroke="#ffbf48" strokeWidth="2"
        d="M0 -20C2 -5 4 -3 16 0C4 3 2 5 0 20C-2 5 -4 3 -16 0C-4 -3 -2 -5 0 -20Z" />
    </g>
  )
}

export function TableScene() {
  return (
    <HeaderArt name="tabletop"
      back={<>
        <TableLayer name="wine" />
        <Glint at="translate(483 38)" />
      </>}
      middle={<>
        <TableLayer name="plate" />
        <Steam transform="translate(222 76)" />
        <Glint at="translate(252 103) scale(.85)" />
      </>}
      front={<Recipe />}
    />
  )
}

export function KitchenScene() {
  return (
    <HeaderArt name="kitchen"
      middle={<>
        <Stew />
        <Steam transform="translate(269 67) scale(1 .76)" />
      </>}
      front={<>
        <PrepBoard />
        <Spoon />
      </>}
    />
  )
}
