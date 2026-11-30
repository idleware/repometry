// A browser document for the viewer tests: importing this module first gives the test file a happy-dom window as its
// globals, so viewer modules that touch `document` at load time see one. Each test file runs in its own process.
import { readFileSync } from 'node:fs';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';

/** Globals Node already has and the tests rely on: timers, the console, the process, Node's own fetch and crypto. */
const keep = new Set(['undefined', 'NaN', 'Infinity', 'globalThis', 'global', 'console', 'process', 'performance', 'crypto',
  'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask',
  'structuredClone', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'AbortController', 'AbortSignal', 'Buffer']);

// Loaded by name, so its type declarations, which need newer Node stream types, stay out of the compilation.
const happyDom = 'happy-dom';
const { Window } = await import(happyDom) as { Window: new (options: object) => HappyWindow };

interface HappyWindow {
  readonly localStorage: Storage;
  readonly sessionStorage: Storage;
  readonly happyDOM: { abort(): Promise<void>; close(): Promise<void>; setURL(url: string): void };
}

export const window = new Window({
  url: 'http://localhost/',
  width: 1280,
  height: 800,
  settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true },
});

const target = globalThis as Record<string, unknown>;
for (const key of Object.getOwnPropertyNames(window)) {
  // ECMAScript built-ins (Object, Array, Promise…) stay Node's own, so values cross between the test and the code.
  if (keep.has(key) || isBuiltin(key)) continue;
  const value = (window as unknown as Record<string, unknown>)[key];
  Object.defineProperty(target, key, { value: typeof value === 'function' && /^[a-z]/.test(key) ? value.bind(window) : value,
    configurable: true, writable: true });
}
target.window = window;

// happy-dom has no Option constructor; the viewer's pickers build their options with one, as a browser makes them.
target.Option = function Option(text = '', value?: string, defaultSelected = false, selected = false): HTMLOptionElement {
  const option = document.createElement('option');
  option.textContent = text;
  if (value !== undefined) option.value = value;
  option.defaultSelected = defaultSelected;
  option.selected = selected;
  return option;
};

function isBuiltin(key: string): boolean {
  return ['Object', 'Function', 'Array', 'Number', 'Boolean', 'String', 'Symbol', 'BigInt', 'Date', 'RegExp', 'Error', 'TypeError',
    'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError', 'Promise', 'Map', 'Set', 'WeakMap',
    'WeakSet', 'WeakRef', 'FinalizationRegistry', 'Proxy', 'Reflect', 'JSON', 'Math', 'Intl', 'ArrayBuffer', 'SharedArrayBuffer',
    'DataView', 'Atomics', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array',
    'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'Iterator'].includes(key);
}

after(async () => {
  await window.happyDOM.abort();
  await window.happyDOM.close();
});

const shellFile = fileURLToPath(new URL('../../../../../src/main/resources/viewer/index.html', import.meta.url));

/** Puts the viewer's real page skeleton (index.html without its scripts) into the document. */
export function loadShell(): void {
  const html = readFileSync(shellFile, 'utf8').replace(/<script\b[\s\S]*?<\/script>/g, '');
  document.documentElement.innerHTML = html.replace(/^[\s\S]*?<html[^>]*>/i, '').replace(/<\/html>[\s\S]*$/i, '');
}

/** An empty body, cleared storage, and the given address, for the next test. */
export function resetDom(url = 'http://localhost/'): void {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.happyDOM.setURL(url);
}
