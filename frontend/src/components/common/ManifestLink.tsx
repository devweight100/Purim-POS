/**
 * The installable-app manifest link, rendered by each area's layout so it is in the server HTML (React hoists it into
 * <head>). Safari's "Add to Home Screen" reads the manifest of the page as loaded, so a link swapped later by script
 * is too late: the customer display iPad got the POS manifest (start_url /pos) and its icon opened the login page.
 * crossOrigin="use-credentials": on the staff host (Cloudflare Access) a manifest fetched without cookies never loads
 * (app/manifest.webmanifest/route.ts, docs/app-icon.md).
 */
export function ManifestLink({ app }: { app?: 'display' }) {
  return <link rel="manifest" href={app ? `/manifest.webmanifest?app=${app}` : '/manifest.webmanifest'} crossOrigin="use-credentials" />;
}
