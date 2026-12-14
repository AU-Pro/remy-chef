import { useId } from "react"

const outline = "#60200d"
const cream = "var(--rh-cream)"

function Bubble({ transform }: { transform: string }) {
  return (
    <g transform={transform}>
      <g className="broth-bubble">
        <circle r="13" fill="#ff8b25" fillOpacity=".76" stroke="#ffdb7b" strokeWidth="3" />
        <path d="M-7 -2Q-6 -7 -1 -8" stroke="white" strokeWidth="5" />
      </g>
      <path className="broth-pop" d="M-10 -47L-17 -56M1 -50L4 -63M12 -44L22 -49" stroke="#ffad36" strokeWidth="5" />
    </g>
  )
}

export function Stew() {
  return (
    <g transform="translate(136 45) scale(.66)">
      <ellipse cx="262" cy="337" rx="127" ry="18" fill={outline} opacity=".36" />
      <image data-layer="stew" href="/scenes/header/kitchen/stew.png" width="520" height="350" />
      {/* The bubbles sit in the gaps between the garnish and the sides of the pot. */}
      <g className="simmer">
        <Bubble transform="translate(125 74)" />
        <Bubble transform="translate(404 77) scale(.85)" />
      </g>
      <g className="burner" fill="#ffec75" stroke="#fff9ce" strokeWidth="2">
        {[194, 225, 257, 289, 318].map((x, i) => (
          <g key={x} transform={`translate(${x} 277) rotate(${(i - 2) * 10})`}>
            <path d="M0 0C-11 -1 -4 -14 0 -21C4 -14 11 -1 0 0Z" />
          </g>
        ))}
      </g>
    </g>
  )
}

export function PrepBoard() {
  const tomato = useId()
  const board = "M91 197Q95 188 110 188L196 191Q210 192 212 201L222 239V248Q222 260 205 260L89 255Q73 254 74 243V235Z"
  return (
    <g stroke={outline} strokeWidth="4">
      <radialGradient id={tomato} cx=".34" cy=".3" r=".65">
        <stop stopColor="#ff7643" />
        <stop offset=".55" stopColor="#ff310f" />
        <stop offset="1" stopColor="#cb1006" />
      </radialGradient>
      <path d={board} stroke={cream} strokeWidth="11" />
      <path d={board} fill="#bf5c23" />
      <path d="M91 197Q95 188 110 188L196 191Q210 192 212 201L222 239Q222 250 205 250L89 245Q72 244 74 235Z"
        fill="#ffbc5d" />
      <path d="M85 230L97 201Q99 195 108 195M96 238L152 240M185 241L207 242" stroke="#ffe096" strokeWidth="5" />
      <ellipse cx="149" cy="220" rx="50" ry="10" fill="#b84712" opacity=".55" stroke="none" />
      <path d="M164 214C177 181 198 181 209 182Q205 217 164 214Z" fill="#82a718" />
      <path d="M165 216L197 193" stroke="#46590c" strokeWidth="3" />
      <path d="M139 164C104 160 88 190 104 211C120 231 170 226 176 202C183 177 160 157 139 164Z"
        fill={`url(#${tomato})`} />
      <path d="M105 201Q112 219 144 217" stroke="#ff4825" strokeWidth="4" />
      <path d="M124 170L114 160Q126 158 135 163L144 152L146 164Q157 158 166 165L151 170Q157 174 157 180L139 173L126 180L129 171Z"
        fill="#98bb10" strokeWidth="3.5" />
      <path d="M112 187Q113 182 119 180" stroke="white" strokeWidth="7" />
      <circle cx="111" cy="195" r="2.5" fill="#ffedbb" stroke="none" />
    </g>
  )
}

export function Spoon() {
  const silver = useId()
  const spoon = "M25 -8L106 -14Q124 -15 124 -2Q124 11 106 10L24 6C6 36 -42 27 -41 1C-40 -22 6 -32 25 -8Z"
  return (
    <g transform="translate(427 224) rotate(-29)" stroke={outline} strokeWidth="4">
      <linearGradient id={silver} x2="0" y2="1">
        <stop stopColor="#fff6de" />
        <stop offset=".42" stopColor="#f7ffff" />
        <stop offset=".55" stopColor="#b0d9df" />
        <stop offset="1" stopColor="#70969b" />
      </linearGradient>
      <path d={spoon} transform="translate(-2 8)" strokeWidth="8" fill={outline} opacity=".32" />
      <g className="spoon-lift">
        <path d={spoon} stroke={cream} strokeWidth="11" />
        <path d={spoon} fill={`url(#${silver})`} />
        <path d="M-33 3C-29 -17 4 -19 16 -5C4 -8 -22 -4 -33 3Z" stroke="none" fill="#80a5aa" />
        <path d="M-30 7Q-19 21 6 10" stroke="white" strokeWidth="6" />
        <path d="M45 -10L106 -14Q124 -15 124 -2Q124 11 106 10L45 7Z" fill="#e98a26" />
        <path d="M52 -4L106 -8" stroke="#ffdb71" strokeWidth="5" />
        <circle cx="110" cy="-2" r="4" fill={outline} stroke="none" />
        <path className="spoon-glint" fill="white" stroke="#ffbe3e" strokeWidth="2"
          d="M-19 -27Q-16 -10 -2 -7Q-16 -5 -19 11Q-21 -5 -36 -7Q-21 -10 -19 -27Z" />
      </g>
    </g>
  )
}
