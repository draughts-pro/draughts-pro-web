import { Window } from 'happy-dom';

// Newer Node versions define their own `localStorage`/`sessionStorage` globals,
// which are undefined unless Node runs with `--localstorage-file`. Vitest does not
// replace globals that already exist, so happy-dom's storage never gets installed.
// Put happy-dom's implementation in place when the global storage is missing.
const storageWindow = new Window();

for (const key of ['localStorage', 'sessionStorage'] as const) {
  if (globalThis[key] === undefined) {
    Object.defineProperty(globalThis, key, {
      value: storageWindow[key],
      configurable: true,
      writable: true,
    });
  }
}
