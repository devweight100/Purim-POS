'use client';

import { useState } from 'react';
import { Camera } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { CameraScanDialog } from './CameraScanDialog';

/**
 * Camera button next to a search box (docs/camera-barcode-scan.md): reads one barcode and puts it in the search.
 * Shown on touch screens only (phones / tablets: `pointer: coarse`); the shop PCs keep their USB scanners.
 */
export function CameraSearchButton({ onCode, className, testId }: { onCode: (code: string) => void; className?: string; testId?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="icon"
        onClick={() => setOpen(true)}
        aria-label="สแกนบาร์โค้ดด้วยกล้อง"
        title="สแกนบาร์โค้ดด้วยกล้อง"
        data-testid={testId}
        className={cn('hidden pointer-coarse:inline-flex h-10 w-10 shrink-0 border-slate-300 bg-white', className)}
      >
        <Camera className="h-5 w-5 text-slate-600" />
      </Button>
      <CameraScanDialog
        open={open}
        onOpenChange={setOpen}
        continuous={false}
        description="ส่องบาร์โค้ดให้อยู่ในกรอบ ได้แล้วจะค้นหาให้ทันที"
        onCode={(code) => {
          onCode(code);
          return { tone: 'ok', text: `ค้นหา ${code}` };
        }}
      />
    </>
  );
}
