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
        <path className="object-illustration__form" d="M-58-29v-7a14 14 0 0 1 14-14h79a14 14 0 0 1 14 14v7Z" />
        <rect className="object-illustration__form" x="-58" y="-34" width="116" height="81" rx="12" />
        <path d="M-58-34H49M-47-22v53a6 6 0 0 0 6 6h79" />
        <path d="M58-9H30a13 13 0 0 0 0 26h28" />
        <circle cx="32" cy="4" r="3.8" fill="currentColor" stroke="none" />
      </>}
      {kind === 'umbrella' && <>
        <path className="object-illustration__outline" d="M0-62v107a13 13 0 0 0 26 0v-4" strokeWidth="7" />
        <path className="object-illustration__form" d="M-72 0C-66-34-36-53 0-53S66-34 72 0Q48-13 24 0Q0-13-24 0Q-48-13-72 0Z" />
        <path d="M0-52C-15-40-23-25-24-1M0-52C15-40 23-25 24-1" />
      </>}
      {kind === 'bag' && <>
        <path className="object-illustration__outline" d="M-27-31v-10a27 19 0 0 1 54 0v10" strokeWidth="6" />
        <rect className="object-illustration__form" x="-55" y="-34" width="110" height="77" rx="13" />
        <path d="M-54-14H54m-56 0v13m-8 0h18" />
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
