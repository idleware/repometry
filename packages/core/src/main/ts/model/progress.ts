/**
 * What a long run says while it works, so a big repository never looks hung: the phase that is taking a while, and for a
 * long loop a count at most once per interval. A quick phase says nothing. Lines only, never in-place updates, so CI logs
 * stay readable.
 */
export interface Progress {
  phase(text: string): void;
  step(done: number, total: number, unit: string): void;
}

export const silentProgress: Progress = { phase() {}, step() {} };

/** A phase is shown once it has run for `delay` milliseconds; counts follow every `interval` milliseconds after that. */
export function lineProgress(write: (line: string) => void, { delay = 3000, interval = 5000 } = {}): Progress {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current = '';
  let shown = true;
  let last = Date.now();
  const show = () => {
    if (shown) return;
    shown = true;
    write(current);
  };
  return {
    phase(text) {
      if (timer !== undefined) clearTimeout(timer);
      current = text;
      shown = false;
      last = Date.now();
      timer = setTimeout(show, delay);
      (timer as { unref?: () => void }).unref?.();
    },
    step(done, total, unit) {
      if (Date.now() - last < interval || done >= total) return;
      show();
      last = Date.now();
      write(`${count(done)} of ${count(total)} ${unit}.`);
    },
  };
}

export function count(value: number): string {
  return value.toLocaleString('en-US');
}
