/**
 * The shop logo's colours (the rainbow "P": yellow, sky blue, coral red, green) as a stripe along the top of the
 * customer screens. Owner 2026-12-20: bright and clear, in the logo's colours, no dark screens.
 */
export function RainbowBar({ className = '' }: { className?: string }) {
  return (
    <div aria-hidden className={`flex h-2.5 w-full shrink-0 ${className}`}>
      <span className="flex-1 bg-amber-400" />
      <span className="flex-1 bg-sky-500" />
      <span className="flex-1 bg-red-500" />
      <span className="flex-1 bg-green-500" />
    </div>
  );
}
