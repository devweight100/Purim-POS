/**
 * Has the server been updated since this page loaded? (owner 2026-12-30, docs/pos-stale-build-and-online-hold.md)
 *
 * After a server update, a cashier machine that was not refreshed keeps running the old screens. With v1.5.44 that
 * old code still held an online order as a second, local bill. The page remembers the build label the server ran
 * when the page first asked (GET /api/version, e.g. "v1.5.44 · 2026.12.29 · f71e88f"); a different label later
 * means the server now runs newer code than this page was loaded with. Comparing with the server, not with the
 * page's own build label, keeps a dev / test setup (backend and frontend built at different moments) out of it.
 */
export function serverChanged(baseline: string | null, now: string | null | undefined): boolean {
  return !!baseline && !!now && baseline !== 'unknown' && now !== 'unknown' && baseline !== now;
}

export async function serverBuildLabel(): Promise<string | null> {
  try {
    const r = await fetch('/api/version', { cache: 'no-store' });
    if (!r.ok) return null;
    const v = (await r.json()) as { running?: { label?: string } | null };
    return v.running?.label ?? null;
  } catch {
    return null;
  }
}
