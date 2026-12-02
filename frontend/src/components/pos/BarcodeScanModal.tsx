import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useState, useRef, useEffect } from 'react';
import { ScanLine } from 'lucide-react';
import { sellableProducts, useProductStore } from '@/lib/store/product-store';
import { getProductPackagingUnits } from '@/lib/cart-pricing';
import { convertThaiToEnBarcode } from '@/lib/thai-barcode-converter';
import { reportUnknownBarcodeScan } from '@/lib/store/unknown-scan-store';
import { toast } from 'sonner';
import { useHasChanged } from '@/lib/pos/use-has-changed';
import { addToCart } from '@/lib/pos/pos-add';

interface BarcodeScanModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function BarcodeScanModal({ open, onOpenChange }: BarcodeScanModalProps) {
  const [barcode, setBarcode] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  // disabled products (ปิดการใช้งาน) are not sold
  const products = sellableProducts(useProductStore((s) => s.products));

  // closing clears the typed code
  const openChanged = useHasChanged(open);
  if (openChanged && !open && barcode !== '') setBarcode('');

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 100);
  }, [open]);

  const handleScan = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = barcode.trim();
    if (!raw) return;

    const cleanedCode = convertThaiToEnBarcode(raw).toLowerCase().trim();

    // Find product with this barcode (including packaging unit barcodes)
    const product = products.find(p => {
      const matchSku = p.sku?.toLowerCase().trim() === cleanedCode;
      const matchUnit = p.units?.some(u => u.barcode?.toLowerCase().trim() === cleanedCode);
      const pkgUnits = getProductPackagingUnits(p.id);
      const matchPkg = pkgUnits.some(u => u.barcode?.toLowerCase().trim() === cleanedCode);
      return matchSku || matchUnit || matchPkg;
    });
    
    if (product) {
      const pkgUnits = getProductPackagingUnits(product.id);
      const matchedPkg = pkgUnits.find(u => u.barcode === barcode);
      
      let unit = product.units.find(u => u.barcode === barcode) || product.units[0];
      if (matchedPkg) {
        unit = {
          id: `pkg-${product.id}-${matchedPkg.name}`,
          unitName: matchedPkg.name,
          factor: matchedPkg.multiplier,
          price: matchedPkg.priceLevel1 || (unit.price * matchedPkg.multiplier),
          barcode: matchedPkg.barcode,
        };
      }
      const u = unit;
      addToCart(product, u, { onAdded: () => toast.success(`เพิ่ม ${product.name} (${u.unitName}) ลงตะกร้าแล้ว`) });
      setBarcode('');
    } else {
      reportUnknownBarcodeScan(raw, convertThaiToEnBarcode(raw));
      setBarcode('');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-white text-slate-900 border-slate-200 sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center">
            <ScanLine className="w-5 h-5 mr-2 text-primary" />
            สแกนบาร์โค้ด
          </DialogTitle>
          <DialogDescription className="text-slate-500">
            ใช้เครื่องสแกนบาร์โค้ด หรือพิมพ์รหัสบาร์โค้ดด้วยตนเอง
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleScan} className="space-y-4 pt-4">
          <Input 
            ref={inputRef}
            placeholder="รหัสบาร์โค้ด..." 
            value={barcode}
            onChange={(e) => setBarcode(e.target.value)}
            className="bg-slate-50 border-slate-300 h-14 text-xl text-center focus-visible:ring-amber-500"
          />
          <Button type="submit" className="w-full h-12 bg-primary hover:bg-primary/90 text-white font-bold">
            ตกลง
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
