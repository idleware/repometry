import v8 from 'node:v8';

/**
 * Keeps V8 from compiling the WebAssembly grammars a second time with its optimizing compiler. On Node 24 that background
 * work takes gigabytes of memory for a moment and ends about when the parsing does. The flags hold for the whole process,
 * so they are set before a plugin loads or a file thread starts.
 */
export function preferWasmBaseline(): void {
  v8.setFlagsFromString('--no-wasm-tier-up --no-wasm-dynamic-tiering');
}
