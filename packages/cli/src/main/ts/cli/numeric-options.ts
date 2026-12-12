export function count(value: string | undefined, name: string, minimum = 0): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < minimum) throw new Error(`${name} must be an integer of at least ${minimum}`);
  return number;
}

export function port(value: string): number {
  const number = count(value, '--port')!;
  if (number > 65535) throw new Error('--port must be an integer from 0 to 65535');
  return number;
}
