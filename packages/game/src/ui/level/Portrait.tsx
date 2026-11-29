import { useId } from "react";
// Citizens' portraits, drawn in code (flat shapes in the town's palette):
// no image files, crisp at any size.

/** Rosa the baker: a round face, a dark bun under her baker's cap, flour on one cheek. */
function Rosa() {
  return (
    <>
      <circle cx="40" cy="40" r="40" fill="#f3dfc1" />
      {/* Shoulders and apron. */}
      <path d="M12 80 C14 60 26 54 40 54 C54 54 66 60 68 80 Z" fill="#c86f4c" />
      <path d="M28 80 L30 62 C34 64 46 64 50 62 L52 80 Z" fill="#fffaf0" />
      {/* Neck and face. */}
      <rect x="35" y="46" width="10" height="10" rx="4" fill="#d9a27c" />
      <ellipse cx="40" cy="36" rx="15" ry="16" fill="#e8b48e" />
      {/* Hair: a bun behind, a fringe under the cap. */}
      <circle cx="54" cy="26" r="7" fill="#4a2f25" />
      <path d="M25 33 C25 20 55 20 55 33 C50 27 32 27 25 33 Z" fill="#4a2f25" />
      {/* Baker's cap. */}
      <path
        d="M24 24 C22 12 32 8 36 12 C38 6 46 6 48 12 C54 8 60 16 56 24 Z"
        fill="#fffaf0"
        stroke="#e6dccb"
        strokeWidth="1"
      />
      <rect
        x="25"
        y="21"
        width="30"
        height="6"
        rx="3"
        fill="#fffaf0"
        stroke="#e6dccb"
        strokeWidth="1"
      />
      {/* Eyes, smile, cheeks, a dab of flour. */}
      <circle cx="34" cy="37" r="1.8" fill="#2b2420" />
      <circle cx="46" cy="37" r="1.8" fill="#2b2420" />
      <path
        d="M34 44 C37 47 43 47 46 44"
        stroke="#8a4a36"
        strokeWidth="1.8"
        fill="none"
        strokeLinecap="round"
      />
      <circle cx="30.5" cy="42" r="2.6" fill="#e58f7a" opacity="0.55" />
      <circle cx="49.5" cy="42" r="2.6" fill="#e58f7a" opacity="0.55" />
      <ellipse cx="50" cy="45" rx="3" ry="1.6" fill="#ffffff" opacity="0.85" />
    </>
  );
}

const PORTRAITS: Readonly<Record<string, () => React.JSX.Element>> = {
  rosa: Rosa,
};

/** A citizen's portrait in a circle, `size` px across. */
export function Portrait({
  id,
  size,
  label,
}: {
  readonly id: string;
  readonly size: number;
  readonly label: string;
}) {
  const Face = PORTRAITS[id] ?? Rosa;
  // Each portrait clips with its own id: several may be on screen at once.
  const clip = `portrait-${useId().replace(/:/g, "")}`;
  return (
    <svg
      className="portrait"
      width={size}
      height={size}
      viewBox="0 0 80 80"
      role="img"
      aria-label={label}
    >
      <clipPath id={clip}>
        <circle cx="40" cy="40" r="40" />
      </clipPath>
      <g clipPath={`url(#${clip})`}>
        <Face />
      </g>
    </svg>
  );
}
