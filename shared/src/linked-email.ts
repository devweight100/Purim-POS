/**
 * Google / Gmail address linked to a shop user (owner 2026-12-22, docs/google-login.md). A login through
 * Cloudflare Access proves the visitor owns an e-mail address; the user whose linked address matches is signed in.
 */

export const LINKED_EMAIL_MAX = 254;

/**
 * The address as stored: trimmed, lower case. '' = no address (clears the link). null = not a valid address.
 * Simple shape check only (name@domain.tld, no spaces); Cloudflare Access sends the address it verified.
 */
export function normalizeLinkedEmail(raw: unknown): string | null {
  if (raw === null || raw === undefined) return '';
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  if (!v) return '';
  if (v.length > LINKED_EMAIL_MAX) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}
