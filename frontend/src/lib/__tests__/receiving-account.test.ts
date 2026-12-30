import { describe, expect, it } from 'vitest';
import { receivingAccountLabel } from '../receiving-account';

describe('receivingAccountLabel (docs/transfer-receipts-report.md)', () => {
  it('bank, full number, account name', () => {
    expect(receivingAccountLabel({ bankName: 'กสิกรไทย', accountNumber: '123-4-56789-0', accountName: 'ร้านปุริม' })).toBe('กสิกรไทย 123-4-56789-0 (ร้านปุริม)');
    expect(receivingAccountLabel({ bankName: 'กสิกรไทย', accountNumber: '123', accountName: '' })).toBe('กสิกรไทย 123');
    expect(receivingAccountLabel(null)).toBeUndefined();
    expect(receivingAccountLabel({ bankName: '', accountNumber: '' })).toBeUndefined();
  });
});
