const ARMS = [80, 220, 360];
const TWIGS = [-46, 0, 46];

/** Decorative pillar → cluster → article tree. Stroke weight follows the level. */
export default function BranchArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 520 440" preserveAspectRatio="xMaxYMid slice" className={className} aria-hidden="true" fill="none" style={{ stroke: 'rgb(var(--signal))' }}>
      {ARMS.map((y, arm) =>
        TWIGS.map((dy, i) => (
          <g key={`${y}${dy}`}>
            <path
              className="branch-grow"
              style={{ animationDelay: `${0.75 + arm * 0.08}s` }}
              pathLength={1}
              strokeWidth={8}
              d={`M318 ${y} C 380 ${y} 366 ${y + dy} 428 ${y + dy} H456`}
            />
            <circle className="branch-tip" style={{ animationDelay: `${1.2 + arm * 0.08 + i * 0.05}s`, fill: 'rgb(var(--signal))', stroke: 'none' }} cx={464} cy={y + dy} r={13} />
          </g>
        ))
      )}
      {ARMS.map(y => (
        <path key={y} className="branch-grow" style={{ animationDelay: '0.35s' }} pathLength={1} strokeWidth={26} d={`M120 220 C 236 220 180 ${y} 296 ${y} H326`} />
      ))}
      <path className="branch-grow" pathLength={1} strokeWidth={64} d="M-400 220 H150" />
    </svg>
  );
}
