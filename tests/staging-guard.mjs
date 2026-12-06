// Shared staging target guard. Allowlist only: the target host
// must be listed in ECOVATE_STAGING_HOSTS (comma-separated) and
// ECOVATE_STAGING_CONFIRM must be 'staging'. Photo URLs must be on
// an allowlisted host too, so test credentials are never sent to
// production or an arbitrary host.
export function assertStagingTarget(url, label) {
  const allow = (process.env.ECOVATE_STAGING_HOSTS || '')
    .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { /* below */ }
  if (!host || allow.length === 0 || !allow.includes(host) || process.env.ECOVATE_STAGING_CONFIRM !== 'staging') {
    console.error(`FAIL - refusing ${label}: host must be in ECOVATE_STAGING_HOSTS with ECOVATE_STAGING_CONFIRM=staging`);
    process.exit(1);
  }
  return host;
}
