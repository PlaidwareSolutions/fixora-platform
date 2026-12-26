/** A service van in front of a house, in the colours of the founder's drawings. Decoration only. */
export function WorkPicture({ className = 'work-picture' }: { readonly className?: string }) {
  return (
    <svg className={className} viewBox="-6 6 332 188" aria-hidden="true" focusable="false">
      <circle cx="232" cy="62" r="50" fill="#ffd283" />
      <ellipse cx="66" cy="34" rx="24" ry="3" fill="#fff1ce" />
      <ellipse cx="74" cy="30" rx="11" ry="5" fill="#fff1ce" />
      <ellipse cx="160" cy="170" rx="158" ry="22" fill="#194e45" />
      <ellipse cx="150" cy="104" rx="20" ry="46" fill="#83b799" />
      <rect x="149" y="82" width="2" height="78" fill="#194e45" />
      <ellipse cx="302" cy="112" rx="17" ry="44" fill="#83b799" />
      <rect x="301" y="90" width="2" height="70" fill="#194e45" />
      <rect x="262" y="44" width="12" height="34" fill="#ec915c" />
      <rect x="260" y="42" width="16" height="5" fill="#103e39" />
      <rect x="176" y="92" width="112" height="66" fill="#fff1ce" />
      <polygon points="162,96 232,42 302,96" fill="#103e39" />
      <polygon points="180,94 232,54 284,94" fill="#317367" />
      <circle cx="232" cy="78" r="6" fill="#ffc06b" />
      <rect x="240" y="108" width="30" height="50" fill="#194e45" />
      <rect x="243" y="111" width="24" height="47" fill="#ec915c" />
      <rect x="194" y="108" width="28" height="26" fill="#194e45" />
      <rect x="197" y="111" width="22" height="20" fill="#ffc06b" />
      <rect x="207" y="111" width="2" height="20" fill="#194e45" />
      <ellipse cx="286" cy="158" rx="18" ry="12" fill="#b5d5ae" />
      <path
        d="M24 82h92c5 0 9 4 9 9v2h26c5 0 9 2 12 6l17 23c2 3 3 6 3 9v23H24z"
        fill="#fdfdf8"
        stroke="#103e39"
        strokeWidth="3"
        strokeLinejoin="round"
      />
      <path d="M24 128h158v26H24z" fill="#1f8a70" />
      <path
        d="M133 102h17c3 0 6 1 8 4l12 17h-37z"
        fill="#b9e6dc"
        stroke="#103e39"
        strokeWidth="3"
      />
      <path
        d="M56 113 74 97l18 16"
        fill="none"
        stroke="#1f8a70"
        strokeWidth="6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="67" y="112" width="14" height="9" fill="#1f8a70" />
      <path d="M34 76h84" stroke="#103e39" strokeWidth="4" strokeLinecap="round" />
      <path d="M44 76v6M108 76v6" stroke="#103e39" strokeWidth="3" />
      <rect x="176" y="134" width="9" height="8" rx="2" fill="#ffd283" />
      <circle cx="62" cy="156" r="16" fill="#103e39" />
      <circle cx="62" cy="156" r="7" fill="#b5d5ae" />
      <circle cx="148" cy="156" r="16" fill="#103e39" />
      <circle cx="148" cy="156" r="7" fill="#b5d5ae" />
      <ellipse cx="16" cy="160" rx="18" ry="13" fill="#83b799" />
    </svg>
  );
}
