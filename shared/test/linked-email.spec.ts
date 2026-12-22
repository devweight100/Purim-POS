/** Linked Google e-mail rule. Runs under backend jest and frontend vitest. */
import { normalizeLinkedEmail } from '../src/linked-email';

describe('linked Google e-mail (docs/google-login.md)', () => {
  it('trimmed, lower case; empty clears; bad shapes refused', () => {
    expect(normalizeLinkedEmail('  Somchai.Shop@Gmail.com ')).toBe('somchai.shop@gmail.com');
    expect(normalizeLinkedEmail('')).toBe('');
    expect(normalizeLinkedEmail('   ')).toBe('');
    expect(normalizeLinkedEmail(null)).toBe('');
    expect(normalizeLinkedEmail(undefined)).toBe('');
    expect(normalizeLinkedEmail('no-at-sign')).toBeNull();
    expect(normalizeLinkedEmail('a b@gmail.com')).toBeNull();
    expect(normalizeLinkedEmail('a@gmail')).toBeNull();
    expect(normalizeLinkedEmail(42)).toBeNull();
    expect(normalizeLinkedEmail(`${'a'.repeat(250)}@x.co`)).toBeNull();
  });
});
