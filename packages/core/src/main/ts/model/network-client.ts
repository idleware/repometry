/** A base URL can include an API prefix. Only loopback endpoints can opt into plain HTTP. */
export function networkBase(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Expected an HTTPS base URL');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    || url.username || url.password || url.href.includes('?') || url.href.includes('#')) {
    throw new Error('Expected an HTTPS base URL without credentials, query or fragment');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

export function repometryUserAgent(version = '0.0.0'): string {
  return 'repometry/' + version;
}
