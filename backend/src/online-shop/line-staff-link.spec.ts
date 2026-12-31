import { defaultBackOfficeUrl } from './line-staff.service';

describe('staff alert link default (docs/https-remote.md)', () => {
  it('uses the staff host over https when staff remote access is on', () => {
    expect(defaultBackOfficeUrl({ STAFF_REMOTE_HOST: 'pos.example.com' } as NodeJS.ProcessEnv)).toBe('https://pos.example.com');
  });
  it('falls back to the LAN address (http, shop Wi-Fi) when it is off', () => {
    expect(defaultBackOfficeUrl({ POS_PORT: '3000' } as NodeJS.ProcessEnv)).toMatch(/^http:\/\/[^/]+:3000$/);
  });
});
