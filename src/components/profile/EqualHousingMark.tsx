/** The mark that closes an agent's public page and anything they print from it. */
export function EqualHousingMark({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 100 100"
      fill="currentColor"
      role="img"
      aria-label="Equal Housing Opportunity"
    >
      {/* Simple Equal Housing symbol */}
      <circle cx="50" cy="50" r="45" stroke="currentColor" strokeWidth="3" fill="none" />
      <rect
        x="30"
        y="20"
        width="40"
        height="60"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
      />
      <line x1="35" y1="45" x2="65" y2="45" stroke="currentColor" strokeWidth="3" />
      <line x1="35" y1="55" x2="65" y2="55" stroke="currentColor" strokeWidth="3" />
    </svg>
  );
}
