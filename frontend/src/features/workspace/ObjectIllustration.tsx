function objectKind(category: string) {
  if (/우산/.test(category)) return 'umbrella'
  if (/지갑/.test(category)) return 'wallet'
  if (/가방|배낭|백팩/.test(category)) return 'bag'
  if (/휴대전화|휴대폰|핸드폰|스마트폰|아이폰|통신기기/.test(category)) return 'phone'
  if (/카드/.test(category)) return 'card'
  return 'other'
}

export default function ObjectIllustration({ category = '' }: { category?: string }) {
  const kind = objectKind(category)
  return <svg className="object-illustration" viewBox="-105 -80 210 160" fill="none" aria-hidden="true">
    <ellipse className="object-illustration__shadow" cx="0" cy="40" rx="80" ry="20" />
    <g transform="rotate(-10)" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      {kind === 'wallet' && <>
        <rect className="object-illustration__form" x="-67" y="-44" width="134" height="88" rx="12" />
        <path d="M-56-32H56m-112 64H56" strokeDasharray="2.5 4" />
        <rect x="26" y="11" width="25" height="13" rx="3" fill="currentColor" stroke="none" />
      </>}
      {kind === 'umbrella' && <>
        <path className="object-illustration__form" d="M-73-17q26-12 134-3l13 10-8 27Q-25 25-73 13Z" />
        <path d="M-46-22v40m25-42v44m46-43v43m28-42v38M74 0q22-15 23 8 1 17-24 4M-78-8l5-1m-5 12 5 1" />
      </>}
      {kind === 'bag' && <>
        <rect className="object-illustration__form" x="-55" y="-34" width="110" height="77" rx="13" />
        <path d="M-27-34v-9c0-20 54-20 54 0v9M-54-14H54m-56 0v13m-8 0h18" />
      </>}
      {kind === 'phone' && <>
        <rect className="object-illustration__form" x="-30" y="-61" width="60" height="122" rx="12" />
        <rect x="-22" y="-50" width="21" height="25" rx="5" />
        <circle cx="-15" cy="-43" r="2.6" fill="currentColor" stroke="none" />
        <circle cx="-8" cy="-33" r="2.6" fill="currentColor" stroke="none" />
      </>}
      {kind === 'card' && <>
        <rect className="object-illustration__form" x="-65" y="-38" width="130" height="76" rx="9" />
        <path d="M-54-21H54m-3 44H25" />
        <rect x="-53" y="-2" width="21" height="16" rx="4" />
      </>}
      {kind === 'other' && <>
        <rect className="object-illustration__form" x="-43" y="-43" width="86" height="86" rx="13" />
        <path d="M-19-15h38m-38 15h38m-38 15H8" />
      </>}
    </g>
  </svg>
}
