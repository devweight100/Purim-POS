'use client';

export function ThanksView({ storeName }: { storeName: string }) {
  return (
    <div data-testid="display-thanks" className="flex h-full w-full flex-col items-center justify-center gap-4 bg-emerald-700 px-8 text-center text-white">
      <div className="text-8xl font-bold">ขอบคุณครับ</div>
      {storeName && <div className="text-3xl break-words">{storeName}</div>}
    </div>
  );
}
