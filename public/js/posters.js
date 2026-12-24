const THEMES = {
  aurora: { bg1: '#0f172a', bg2: '#311042', accent1: '#f43f5e', accent2: '#38bdf8' },
  amber: { bg1: '#18120b', bg2: '#3d220a', accent1: '#f59e0b', accent2: '#fb7185' },
  crimson: { bg1: '#1a0a12', bg2: '#450a20', accent1: '#fb7185', accent2: '#facc15' },
  cobalt: { bg1: '#091428', bg2: '#132a5c', accent1: '#3b82f6', accent2: '#22d3ee' },
  violet: { bg1: '#120b24', bg2: '#2e1065', accent1: '#a855f7', accent2: '#ec4899' },
  emerald: { bg1: '#071a15', bg2: '#0f392c', accent1: '#10b981', accent2: '#34d399' },
};

export function posterStyle(theme = 'aurora') {
  const t = THEMES[theme] || THEMES.aurora;
  return `background: radial-gradient(circle at 80% 18%, ${t.accent1}44 0%, transparent 52%), radial-gradient(circle at 18% 85%, ${t.accent2}33 0%, transparent 50%), linear-gradient(145deg, ${t.bg1} 0%, ${t.bg2} 100%);`;
}

export function posterDecorSvg(theme = 'aurora', category = 'Music') {
  const t = THEMES[theme] || THEMES.aurora;
  const motif =
    category === 'Music'
      ? `<circle cx="240" cy="88" r="56" stroke="${t.accent1}" stroke-opacity="0.35" stroke-width="1.5" fill="none"/>
         <circle cx="240" cy="88" r="36" stroke="${t.accent2}" stroke-opacity="0.45" stroke-width="1" fill="none"/>
         <path d="M24 148 Q 95 92 165 138 T 300 105" stroke="${t.accent2}" stroke-opacity="0.4" stroke-width="1.5" fill="none"/>`
      : category === 'Sports'
      ? `<polygon points="245,24 295,112 195,112" stroke="${t.accent2}" stroke-opacity="0.35" stroke-width="1.5" fill="none"/>
         <line x1="20" y1="140" x2="290" y2="62" stroke="${t.accent1}" stroke-opacity="0.35" stroke-width="1.5"/>`
      : `<rect x="195" y="30" width="76" height="76" rx="16" transform="rotate(14 233 68)" stroke="${t.accent1}" stroke-opacity="0.38" stroke-width="1.5" fill="none"/>
         <circle cx="72" cy="128" r="28" stroke="${t.accent2}" stroke-opacity="0.3" stroke-width="1.5" fill="none"/>`;

  return `<svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" class="poster-svg" aria-hidden="true">
    <defs>
      <pattern id="grid-${theme}" width="24" height="24" patternUnits="userSpaceOnUse">
        <path d="M 24 0 L 0 0 0 24" fill="none" stroke="#ffffff" stroke-opacity="0.045" stroke-width="1"/>
      </pattern>
    </defs>
    <rect width="320" height="180" fill="url(#grid-${theme})"/>
    ${motif}
  </svg>`;
}
