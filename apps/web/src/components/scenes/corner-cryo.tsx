import { Cutout, Eyes, Hose, Shoe, Spark, blue, ink, shadow, white } from "./corner-parts"

const frost = "color-mix(in srgb, var(--rh-cobalt) 26%, var(--rh-white))"
const enamel = "color-mix(in srgb, var(--rh-sage) 40%, var(--rh-cobalt))"

function Fridge() {
  return (
    <>
      <g className="corner-fridge">
        <Hose d="M38 46C3 41 5 71 23 70" />
        <Cutout fill="var(--rh-cobalt-deep)" d="M32 21Q33 8 54 8L91 9Q108 10 108 27L107 73Q107 84 95 85H47Q30 85 30 73Z" />
        <path fill={enamel} d="M46 23Q48 11 60 11H94Q108 11 108 28L107 74Q107 84 95 85H57Q44 85 44 73Z" />
        <path fill={blue} stroke="none" d="M104 25L103 74Q102 81 95 82H57Q50 82 49 76H88Q98 76 99 67Z" />
        <path d="M32 29L46 31H108M35 76L36 69M35 64L36 34" strokeWidth="3" />
        <path d="M51 24Q51 16 60 16H72M78 16H80" stroke={frost} strokeWidth="3.4" />
        <path d="M93 16V26M88 18L98 24M88 24L98 18" stroke={white} strokeWidth="2.5" />
        <rect x="50" y="37" width="7.5" height="23" rx="3.7" fill={shadow} strokeWidth="2.4" />
        <path d="M53 41V51" stroke={white} strokeWidth="2.6" />
        <path d="M65 40Q69 36 73 37M88 36Q94 34 98 38" strokeWidth="2.4" />
        <Eyes transform="translate(82 51) scale(1.13 .99)" gaze="corner-ice-gaze" />
        <path fill={ink} d="M70 64Q83 70 93 61Q90 79 75 71Z" />
        <path fill="var(--rh-nose)" d="M76 69Q81 66 86 70Q81 74 76 69Z" stroke="none" />
        <path d="M66 61L62 64M100 58L97 61" stroke="var(--rh-nose)" strokeWidth="3.6" />
        <path fill={shadow} d="M16 64Q21 59 26 60L29 73Q24 78 19 76Z" />
        <path fill={white} d="M22 64Q20 54 26 54Q30 53 32 58Q41 54 44 62Q48 70 40 75Q32 80 26 73Z" />
        <path d="M32 58L34 62M44 62Q37 62 37 66M44 69H39" strokeWidth="2.3" />
      </g>
      <path d="M53 85Q44 88 49 97M89 85Q101 88 93 97" strokeWidth="7.5" />
      <Shoe transform="translate(49 97) scale(-1.1 .93)" fill="var(--rh-cobalt-deep)" />
      <Shoe transform="translate(93 98) rotate(-7) scale(1.1 .93)" fill="var(--rh-cobalt-deep)" />
    </>
  )
}

function Catch() {
  return (
    <g className="corner-catch">
      <Hose d="M107 57Q131 72 131 46" />
      <path d="M123 41L137 40Q143 48 136 50L125 51Q118 48 123 41Z" fill={shadow} />
      <Cutout fill={white} d="M126 43Q117 39 115 28Q115 21 121 25L124 29Q120 10 128 12Q132 12 133 25Q135 9 141 14Q145 16 141 30Q149 19 151 27Q152 37 138 43Z" />
      <path d="M124 29Q132 29 133 36M132 20L133 25M141 26V31" strokeWidth="2.4" />
    </g>
  )
}

function IceCube() {
  return (
    <g className="corner-cube">
      <Cutout fill={blue} d="M140 75Q139 68 146 65L158 59Q161 57 166 58L190 62Q198 63 197 71L195 91Q195 97 189 100L178 106Q174 108 167 107L144 104Q137 104 138 96Z" />
      <path d="M142 70L157 60Q160 57 168 59L191 63Q196 64 195 68L178 79Z" fill={white} strokeWidth="2.4" />
      <path d="M140 74Q141 67 149 68L172 72Q180 73 179 82L177 100Q176 108 169 107L144 104Q136 103 138 96Z" fill={frost} />
      <path d="M183 79L192 72M183 86L188 82" stroke={frost} strokeWidth="2.5" />
      <path d="M145 79Q144 73 150 74L155 75M172 100H164" stroke={white} strokeWidth="4" />
      <g className="corner-cube-eyes" fill={ink} stroke="none">
        <ellipse cx="149" cy="86" rx="3.3" ry="5.4" />
        <ellipse cx="164" cy="87" rx="3.3" ry="5.4" />
      </g>
      <path d="M152 93Q156 98 160 94" strokeWidth="2.7" />
      <path d="M143 91L146 92M166 94L169 94" stroke="var(--rh-nose)" strokeWidth="3" />
    </g>
  )
}

export function CryoArt() {
  return (
    <g strokeWidth="3.4">
      <ellipse cx="68" cy="109" rx="59" ry="6" fill="var(--rh-shadow)" stroke="none" />
      <path fill={frost} d="M129 104Q120 98 146 97L191 99Q215 103 198 107Q202 114 168 113Q146 117 135 112Q116 110 129 104Z" stroke={blue} strokeWidth="2.5" />
      <ellipse className="corner-cube-shadow" cx="166" cy="104" rx="26" ry="5" fill={blue} opacity=".45" stroke="none" />
      <Fridge />
      <Catch />
      <IceCube />
      <g className="corner-frost">
        <Spark transform="translate(170 13) scale(.9)" />
        <Spark transform="translate(196 22) scale(.74)" />
        <path d="M182 15L187 9M200 38L206 34" stroke={blue} />
      </g>
    </g>
  )
}
