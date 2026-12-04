/** Money / count text for the customer screen (display only; amounts arrive already computed). */
export const baht = (v: number) => '฿' + v.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const thaiInt = (v: number) => v.toLocaleString('th-TH');
