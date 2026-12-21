// Next's route Request URL may use the internal server hostname. For a browser
// origin check, validate the HTTP Host (a browser-controlled request target)
// and never accept a caller-supplied X-Forwarded-Host as an alternative origin.
function hostOrigin(host: string | null, protocol: string): string | null {
  if (!host || !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::[0-9]{1,5})?$/i.test(host)) return null;
  if (protocol !== 'http:' && protocol !== 'https:') return null;
  try { return new URL(protocol + '//' + host).origin; } catch { return null; }
}
export function studioRequestOrigin(request: Request): string | null {
  const parsed = new URL(request.url);
  // Vercel terminates TLS before invoking route handlers; production and
  // preview browser requests are HTTPS.
  const protocol = process.env.VERCEL === '1' ? 'https:' : parsed.protocol;
  const host = request.headers.get('host');
  return host === null ? hostOrigin(parsed.host, protocol) : hostOrigin(host, protocol);
}
export function sameStudioOrigin(request: Request): boolean {
  const expected = studioRequestOrigin(request);
  return expected !== null && request.headers.get('origin') === expected && request.headers.get('sec-fetch-site') !== 'cross-site';
}
export function sameStudioActionOrigin(headers: Headers): boolean {
  const protocol = process.env.VERCEL === '1' ? 'https:' : headers.get('x-forwarded-proto') === 'http' ? 'http:' : 'https:';
  const expected = hostOrigin(headers.get('host'), protocol);
  return expected !== null && headers.get('origin') === expected && headers.get('sec-fetch-site') !== 'cross-site';
}
