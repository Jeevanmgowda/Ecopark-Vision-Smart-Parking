/** A parking P whose bowl is a leaf. */
export function Mark({ size = 34 }: { size?: number }) {
  return (
    <svg viewBox="0 0 34 34" width={size} height={size} aria-hidden="true">
      <rect width="34" height="34" rx="9" fill="#047857" />
      <path
        d="M11.5 26.5V14a6 6 0 0 1 6-6H26v6.5a7 7 0 0 1-7 7h-3.2"
        fill="none"
        stroke="#fff"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M16.4 17.2l4.6-4.4"
        stroke="#7ff0c0"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Brand({ href }: { href?: string }) {
  const body = (
    <>
      <Mark />
      <span className="brand-name">EcoPark Vision</span>
    </>
  );
  return href ? (
    <a className="brand" href={href} aria-label="EcoPark Vision home">
      {body}
    </a>
  ) : (
    <span className="brand">{body}</span>
  );
}
