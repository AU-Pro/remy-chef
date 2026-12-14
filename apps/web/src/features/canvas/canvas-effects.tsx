import { useId } from "react"
import { Scene, paint } from "@/components/scenes/scene"

export function TaskFlame() {
  return <Scene className="flame-slot"><span className="task-flame rh-art" /></Scene>
}

export function RecipeRemy() {
  return (
    <Scene className="recipe-remy rh-art">
      {["recipe-remy", "recipe-remy-ideas"].map((name) => (
        <img key={name} src={`/brand/${name}.png`} srcSet={`/brand/${name}.png 1x, /brand/${name}@2x.png 2x`}
          width={216} height={144} alt="" aria-hidden="true" draggable={false} />
      ))}
    </Scene>
  )
}

export type Burst = { id: number; kind: "seasoning" | "steam"; x: number; y: number }
export function CanvasEffects({ bursts, finish }: { bursts: Burst[]; finish: (id: number) => void }) {
  const id = useId()
  return <div aria-hidden="true" className="canvas-effects pointer-events-none absolute inset-0 overflow-hidden">
    <svg className="ambient-steam" width="100" height="140" viewBox="0 0 100 140" fill="none" focusable="false" stroke="var(--muted-foreground)" strokeWidth="3" strokeLinecap="round">
      <path className="canvas-steam" d="M36 126c-27-28 32-45 8-77-10-12-4-23 4-30"/>
      <path className="canvas-steam" d="M61 110c-14-18 21-34 9-57"/>
    </svg>
    {bursts.map((b) => <svg key={b.id} className={"canvas-burst " + b.kind} focusable="false"
      width="48" height="48" viewBox="-24 -24 48 48" style={{ left: b.x, top: b.y }}
      onAnimationEnd={() => finish(b.id)}>
      {b.kind === "steam" ? <path d="M-15 5c-9-7-2-15 5-14 0-11 14-13 18-3 11-2 16 12 4 16q-16 8-27 1Z"
        fill={paint("paper")} stroke={paint("ink")} strokeWidth="1.5"/> :
        <g stroke={paint("ink")} strokeWidth="1.5"><defs><ellipse id={id + b.id} rx="2.5" ry="3.5"/></defs>
          <use href={"#" + id + b.id} x="-8" y="-4" fill={paint("red")}/><use href={"#" + id + b.id} x="3" y="-12" fill={paint("yellow")}/>
          <use href={"#" + id + b.id} x="10" y="3" fill={paint("mint")}/>
        </g>}
    </svg>)}
  </div>
}
