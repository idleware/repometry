export function registryHost(value: string | undefined, host: string): boolean {
  if (value === undefined) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.host === host && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function configuredMirror(value: string | undefined, origin: string | undefined): boolean {
  if (value === undefined || origin === undefined) return false;
  try {
    const url = new URL(value);
    return url.origin === origin && !url.username && !url.password;
  } catch {
    return false;
  }
}
