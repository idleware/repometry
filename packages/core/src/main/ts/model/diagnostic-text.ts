export function diagnosticLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ');
}
