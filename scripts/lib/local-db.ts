/** Hostnames dev:seed may write to. Compared exactly against the parsed URL hostname. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * True only for a postgres:// URL whose host is a loopback address. The check parses the
 * URL instead of searching the string, so a remote host with "localhost" in its query,
 * user name or password is rejected. URLs with `host`/`hostaddr` query parameters are
 * rejected too, because the driver lets them override the host in the authority.
 */
export function isLoopbackDatabaseUrl(raw: string | undefined): boolean {
  if (!raw) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return false;
  for (const key of url.searchParams.keys()) {
    const k = key.toLowerCase();
    if (k === "host" || k === "hostaddr") return false;
  }
  return LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
}
