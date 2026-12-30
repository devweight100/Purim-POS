import { describe, expect, it } from 'vitest';
import { serverChanged } from '../stale-build';

describe('serverChanged (docs/pos-stale-build-and-online-hold.md)', () => {
  it('only a known, different server build counts', () => {
    expect(serverChanged('v1.5.43 · 2026.12.28 · d7ebc25', 'v1.5.44 · 2026.12.29 · f71e88f')).toBe(true);
    expect(serverChanged('v1.5.44 · 2026.12.29 · f71e88f', 'v1.5.44 · 2026.12.29 · f71e88f')).toBe(false);
    expect(serverChanged(null, 'v1.5.44')).toBe(false); // not reached yet
    expect(serverChanged('v1.5.44', null)).toBe(false); // server down (restarting)
    expect(serverChanged('unknown', 'v1.5.44')).toBe(false);
  });
});
