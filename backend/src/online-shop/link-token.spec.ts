import { issueLinkToken, issueSession, LINK_TOKEN_MINUTES, readLinkToken, readSession } from './shop-session';

describe('"ผูก LINE" QR token (docs/line-link-qr.md)', () => {
  const now = Date.UTC(2026, 11, 10, 3, 0, 0, 500);

  it('reads back the member, the staff user and the issue time (ms)', () => {
    const t = issueLinkToken('cust-1', 'user-1', now);
    expect(readLinkToken(t.token, now + 1000)).toMatchObject({ k: 'link', c: 'cust-1', u: 'user-1', iat: now });
    expect(new Date(t.expiresAt).getTime()).toBe(Math.floor(now / 1000) * 1000 + LINK_TOKEN_MINUTES * 60_000);
  });

  it(`expires after ${LINK_TOKEN_MINUTES} minutes`, () => {
    const t = issueLinkToken('cust-1', null, now);
    expect(readLinkToken(t.token, now + (LINK_TOKEN_MINUTES - 1) * 60_000)).not.toBeNull();
    expect(readLinkToken(t.token, now + (LINK_TOKEN_MINUTES + 1) * 60_000)).toBeNull();
  });

  it('refuses edited tokens and shop session tokens (and the other way round)', () => {
    const t = issueLinkToken('cust-1', null, now).token;
    const [body, sig] = t.split('.');
    const other = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), c: 'cust-2' })).toString('base64url');
    expect(readLinkToken(`${other}.${sig}`, now)).toBeNull();
    expect(readLinkToken(`${body}.${sig.slice(0, -1)}x`, now)).toBeNull();
    expect(readLinkToken(`${t}.x`, now)).toBeNull();
    expect(readLinkToken(undefined, now)).toBeNull();
    const session = issueSession({ sub: 'U1' }, now).token;
    expect(readLinkToken(session, now)).toBeNull();
    expect(readSession(t, now)).toBeNull();
  });
});
