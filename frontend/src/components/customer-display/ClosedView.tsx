'use client';

import { useDrift } from './use-drift';

/** The till has no open shift (or is off): almost black, small text, saves power overnight. */
export function ClosedView() {
  const drift = useDrift();
  return (
    <div data-testid="display-closed" className="flex h-full w-full items-center justify-center bg-black">
      <div className="text-[clamp(22px,2.4vw,30px)] text-slate-600 transition-transform duration-[2000ms]" style={drift}>ปิดให้บริการ</div>
    </div>
  );
}
