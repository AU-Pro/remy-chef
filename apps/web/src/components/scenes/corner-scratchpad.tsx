import { Cutout, Eyes, Hose, InkLine, Shoe, Spark, cream, gold, ink, red, shadow, white } from "./corner-parts"

function Sketchbook() {
  return (
    <>
      <Cutout fill="var(--rh-cobalt-deep)" d="M37 45L126 49L142 106Q143 113 137 113L17 110Q8 110 11 103Z" />
      <path d="M32 44L125 46L136 103L129 108L16 105Z" fill={shadow} />
      <path d="M35 41L120 43L132 102L18 100Z" fill={white} />
      <path d="M36 58L116 61M33 69L108 72M30 80L105 83M28 90L110 93" stroke={shadow} strokeWidth="2.5" />
      <path d="M12 80L18 65L27 66L21 81Z" fill={red} strokeWidth="2.5" />
      <path d="M112 102L129 88Q131 104 112 102Z" fill={cream} strokeWidth="2.5" />
      {[42, 56, 70, 84, 98, 112].map((x) => (
        <g key={x} transform={`translate(${x} 45)`} strokeWidth="3.4">
          <circle r="2" fill={ink} />
          <path d="M0 0C-4 -13 6 -15 6 -6" />
        </g>
      ))}
      <path d="M51 81C46 75 33 65 43 61Q49 58 53 65Q62 54 66 64C69 70 59 78 51 81Z" fill={red} />
      <path d="M44 66Q44 64 47 64" stroke={cream} />
      <path d="M37 87Q58 92 68 82C81 68 66 65 65 78Q63 91 75 87" />
      <g transform="translate(75 87)">
        <InkLine className="corner-scribble" width={29} d="M0 0Q10 -14 9 -3Q7 4 18 -1T29 3" />
      </g>
    </>
  )
}

function Pencil() {
  return (
    <g transform="translate(104 90)">
      <g className="corner-pencil">
        <g transform="rotate(30) scale(1 .95)">
          <Hose d="M-15 -42Q-46 -43 -39 -18" />
          <g className="corner-thumbs">
            <Hose d="M17 -50Q42 -47 42 -70" />
            <path d="M34 -68Q32 -74 38 -75L49 -71Q53 -64 46 -62Z" fill={shadow} />
            <Cutout fill={white} d="M36 -71Q29 -74 29 -81Q28 -87 31 -91C36 -94 39 -88 39 -83Q49 -92 55 -85Q61 -81 56 -76Q58 -70 49 -69Z" />
            <path d="M39 -83Q46 -84 45 -78M55 -85L50 -83M56 -76H51" strokeWidth="2.4" />
          </g>
          <Cutout fill={gold} d="M0 0L-21 -27V-75Q-21 -92 -5 -92H7Q21 -92 21 -77V-27Z" />
          <path d="M9 -26V-68L19 -69V-27L14 -21Z" fill="var(--rh-mustard-deep)" stroke="none" />
          <path d="M-16 -64L-16 -34" stroke={cream} strokeWidth="4" />
          <path d="M-21 -78Q-21 -92 -6 -92H7Q21 -92 21 -78V-74H-21Z" fill="var(--rh-nose)" />
          <path d="M6 -90Q17 -90 19 -80H9Q10 -87 6 -90" fill={red} stroke="none" />
          <path d="M-14 -83Q-12 -87 -7 -87" stroke={cream} strokeWidth="3.5" />
          <path d="M-22 -77Q0 -80 22 -77V-65Q4 -68 -22 -65Z" fill="var(--rh-silver)" />
          <path d="M-18 -71H-11M-6 -72H16" stroke={white} strokeWidth="2.5" />
          <path d="M0 0L-21 -27Q-14 -35 -8 -27Q1 -34 7 -27Q15 -35 21 -27Z" fill={cream} />
          <path d="M11 -27Q16 -32 19 -27L2 -5Z" fill={shadow} stroke="none" />
          <path d="M-7 -9Q0 -13 7 -9L0 0Z" fill={ink} strokeWidth="2" />
          <path d="M-19 -56Q-17 -61 -12 -60M1 -60Q7 -63 11 -58" strokeWidth="2.6" />
          <Eyes transform="translate(-4 -49) rotate(-9) scale(.98 .86)" gaze="corner-sketch-gaze" />
          <path d="M-10 -36Q-4 -31 8 -40Q1 -40 0 -39" strokeWidth="3.3" />
          <path d="M-7 -36Q-13 -28 -17 -34Q-20 -41 -7 -36Z" fill="var(--rh-nose)" strokeWidth="2" />
          <path d="M-45 -25L-34 -26Q-28 -23 -33 -18L-44 -16Q-49 -21 -45 -25Z" fill={shadow} />
          <path fill={white} d="M-44 -19Q-56 -19 -57 -11Q-58 -5 -53 -5Q-49 1 -43 -4Q-35 -1 -33 -8Q-26 -3 -26 -11Q-26 -19 -36 -19Z" />
          <path d="M-53 -5L-51 -11M-43 -4L-42 -11M-33 -8L-34 -12" strokeWidth="2.2" />
        </g>
      </g>
    </g>
  )
}

export function ScratchpadArt() {
  return (
    <g strokeWidth="3.2">
      <ellipse cx="103" cy="109" rx="95" ry="7" fill="var(--rh-shadow)" stroke="none" />
      <Sketchbook />
      <Hose d="M121 73Q149 70 151 94" />
      <g className="corner-kick">
        <Hose d="M128 68Q153 62 172 78" />
        <Shoe transform="translate(172 78) rotate(-34)" />
      </g>
      <Shoe transform="translate(151 94) rotate(-4)" />
      <Pencil />
      <g className="corner-pencil-sparks">
        <Spark transform="translate(80 16) scale(.82)" />
        <path d="M49 24L43 15M60 21L61 12" stroke={gold} strokeWidth="4" />
      </g>
    </g>
  )
}
