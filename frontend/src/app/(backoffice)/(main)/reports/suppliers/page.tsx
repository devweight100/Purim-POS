import { Suspense } from 'react';
import { SupplierProductsReportView } from '@/components/reports/SupplierProductsReport';

export default function SupplierProductsReportPage() {
  // useSearchParams (?supplier=) needs a Suspense boundary for the static build
  return (
    <Suspense fallback={null}>
      <SupplierProductsReportView />
    </Suspense>
  );
}
