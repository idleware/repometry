export function registryHost(value: string | undefined, host: string): boolean {
  if (value === undefined) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.host === host && !url.username && !url.password;
  } catch {
    return false;
  }
}
