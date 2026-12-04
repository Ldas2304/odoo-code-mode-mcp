/**
 * Runs inside a worker thread (see sandbox.ts). Keep this file free of TypeScript-only
 * runtime syntax (enums, parameter properties): under vitest Node loads it directly with
 * type stripping. It imports nothing from the project.
 */
import { Script } from 'node:vm';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { newQuickJSWASMModule, type QuickJSDeferredPromise, type QuickJSHandle } from 'quickjs-emscripten';

export type HostHandler = (name: string, args: unknown[]) => Promise<unknown>;

export interface GuestOptions {
  timeoutMs: number;
  memoryBytes: number;
  maxOutputBytes: number;
  /** JSON-serialisable values exposed as read-only globals. */
  globals?: Record<string, unknown>;
  /** Same as globals, already serialised (a large value serialised once and reused). */
  globalsJson?: Record<string, string>;
  /** JS evaluated before the user code (defines helper APIs on top of `__host`). */
  prelude?: string;
  /** Host functions reachable from the sandbox as `__host(name, ...args)` returning a promise. */
  host?: HostHandler;
}

export interface SandboxResult {
  ok: boolean;
  /** JSON text of the returned value (ok) */
  value?: string;
  error?: { name: string; message: string };
  logs: string[];
  truncated: boolean;
  ms: number;
}

const MAX_STACK = 1024 * 1024;
const MAX_LOG_LINES = 200;

/**
 * Turns the tool input into a call expression. A lone async arrow or function is called;
 * anything else (including a helper `async function f() {}` followed by statements) is
 * the body of an async function. node:vm only compiles the text here, it runs nothing.
 */
export function wrapCode(code: string): string {
  const trimmed = code.trim().replace(/;+\s*$/, '');
  if (/^async\s*(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.test(trimmed) || /^async\s+function\b/.test(trimmed)) {
    const call = `(${trimmed})()`;
    try {
      new Script(call);
      return call;
    } catch {
      // not a single function expression: treat it as a body
    }
  }
  return `(async () => {\n${code}\n})()`;
}

/**
 * Runs untrusted JS in QuickJS compiled to WASM (BR-02). The guest has no network, file
 * system, process, module loader or timers: only the globals passed here, `console`, and
 * `__host` when a host handler is given.
 */
export async function runGuest(code: string, opts: GuestOptions): Promise<SandboxResult> {
  const started = Date.now();
  const deadline = started + opts.timeoutMs;
  const logs: string[] = [];
  let logBytes = 0;
  let logsTruncated = false;

  const QuickJS = await newQuickJSWASMModule();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(opts.memoryBytes);
  runtime.setMaxStackSize(MAX_STACK);
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const vm = runtime.newContext();
  const pending = new Set<QuickJSDeferredPromise>();

  const finish = (result: Omit<SandboxResult, 'logs' | 'ms' | 'truncated'> & { truncated?: boolean }): SandboxResult => {
    for (const d of pending) {
      try { d.dispose(); } catch { /* module is discarded anyway */ }
    }
    try { vm.dispose(); runtime.dispose(); } catch { /* idem */ }
    return { ...result, truncated: Boolean(result.truncated) || logsTruncated, logs, ms: Date.now() - started };
  };

  try {
    // console.log / warn / error -> captured lines
    const consoleObj = vm.newObject();
    for (const level of ['log', 'info', 'warn', 'error']) {
      const fn = vm.newFunction(level, (...argHandles: QuickJSHandle[]) => {
        const line = argHandles.map((h) => {
          const v = vm.dump(h);
          return typeof v === 'string' ? v : safeJson(v);
        }).join(' ');
        if (logs.length >= MAX_LOG_LINES || logBytes + line.length > opts.maxOutputBytes) {
          logsTruncated = true;
          return;
        }
        logBytes += line.length;
        logs.push(level === 'log' || level === 'info' ? line : `[${level}] ${line}`);
      });
      vm.setProp(consoleObj, level, fn);
      fn.dispose();
    }
    vm.setProp(vm.global, 'console', consoleObj);
    consoleObj.dispose();

    const globalsJson = [
      ...Object.entries(opts.globals ?? {}).map(([name, value]) => [name, JSON.stringify(value)]),
      ...Object.entries(opts.globalsJson ?? {}),
    ];
    for (const [name, json] of globalsJson) {
      // Passed as a string handle and parsed in the guest: no copy of the JSON inside JS source.
      const str = vm.newString(json);
      vm.setProp(vm.global, '__json', str);
      str.dispose();
      const res = vm.evalCode(`globalThis[${JSON.stringify(name)}] = Object.freeze(JSON.parse(globalThis.__json)); delete globalThis.__json;`);
      if (res.error) {
        const err = vm.dump(res.error);
        res.error.dispose();
        return finish({ ok: false, error: toError(err) });
      }
      res.value.dispose();
    }

    if (opts.host) {
      const host = opts.host;
      const hostFn = vm.newFunction('__host', (nameHandle: QuickJSHandle, argsHandle: QuickJSHandle) => {
        const name = vm.getString(nameHandle);
        const args = JSON.parse(vm.getString(argsHandle)) as unknown[];
        const deferred = vm.newPromise();
        pending.add(deferred);
        host(name, args).then(
          (value) => {
            if (!deferred.alive) return;
            const h = vm.newString(JSON.stringify(value === undefined ? null : value));
            deferred.resolve(h);
            h.dispose();
          },
          (err: Error) => {
            if (!deferred.alive) return;
            const h = vm.newError({ name: err.name || 'Error', message: err.message });
            deferred.reject(h);
            h.dispose();
          },
        ).finally(() => {
          pending.delete(deferred);
          if (vm.alive) runtime.executePendingJobs();
        });
        return deferred.handle;
      });
      vm.setProp(vm.global, '__host', hostFn);
      hostFn.dispose();
    }

    if (opts.prelude) {
      const res = vm.evalCode(opts.prelude, 'prelude.js');
      if (res.error) {
        const err = vm.dump(res.error);
        res.error.dispose();
        return finish({ ok: false, error: toError(err) });
      }
      res.value.dispose();
    }

    const evaluated = vm.evalCode(`${wrapCode(code)}.then((v) => JSON.stringify(v === undefined ? null : v))`, 'code.js');
    if (evaluated.error) {
      const err = vm.dump(evaluated.error);
      evaluated.error.dispose();
      return finish({ ok: false, error: toError(err) });
    }
    const promiseHandle = evaluated.value;
    const settled = vm.resolvePromise(promiseHandle);
    promiseHandle.dispose();
    runtime.executePendingJobs();

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), Math.max(0, deadline - Date.now()));
    });
    const outcome = await Promise.race([settled, timeout]);
    clearTimeout(timer);

    if (outcome === 'timeout') {
      return finish({ ok: false, error: { name: 'LimitError', message: `Run stopped: exceeded ${opts.timeoutMs / 1000} s` } });
    }
    if (outcome.error) {
      const err = vm.dump(outcome.error);
      outcome.error.dispose();
      return finish({ ok: false, error: toError(err, opts.timeoutMs) });
    }
    const json = vm.getString(outcome.value);
    outcome.value.dispose();
    if (Buffer.byteLength(json, 'utf8') > opts.maxOutputBytes) {
      return finish({
        ok: false,
        error: { name: 'LimitError', message: `Result is larger than ${Math.round(opts.maxOutputBytes / 1024)} KB. Return fewer rows or fields, or aggregate.` },
      });
    }
    return finish({ ok: true, value: json });
  } catch (err) {
    return finish({ ok: false, error: toError(err) });
  }
}

function toError(err: unknown, timeoutMs?: number): { name: string; message: string } {
  if (err && typeof err === 'object') {
    const e = err as { name?: unknown; message?: unknown };
    const name = typeof e.name === 'string' ? e.name : 'Error';
    const message = typeof e.message === 'string' ? e.message : safeJson(err);
    if (message === 'interrupted') {
      return { name: 'LimitError', message: `Run stopped: exceeded ${(timeoutMs ?? 0) / 1000} s` };
    }
    if (name === 'InternalError' && /out of memory/.test(message)) {
      return { name: 'LimitError', message: 'Run stopped: out of sandbox memory' };
    }
    if (name === 'RangeError' && /stack/.test(message)) {
      return { name: 'LimitError', message: 'Run stopped: maximum call stack size exceeded' };
    }
    return { name, message };
  }
  return { name: 'Error', message: String(err) };
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export interface WorkerInput {
  code: string;
  opts: Omit<GuestOptions, 'host'>;
  hasHost: boolean;
}

/** Worker entry: host calls go to the main thread as messages, the result comes back as 'done'. */
if (!isMainThread && parentPort) {
  const port = parentPort;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let nextId = 0;
  port.on('message', (msg: { id: number; value?: unknown; error?: { name: string; message: string } }) => {
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.error) w.reject(Object.assign(new Error(msg.error.message), { name: msg.error.name }));
    else w.resolve(msg.value);
  });
  const input = workerData as WorkerInput;
  const host: HostHandler | undefined = input.hasHost
    ? (name, args) =>
        new Promise((resolve, reject) => {
          const id = ++nextId;
          waiting.set(id, { resolve, reject });
          port.postMessage({ type: 'host', id, name, args });
        })
    : undefined;
  runGuest(input.code, { ...input.opts, host }).then((result) => port.postMessage({ type: 'done', result }));
}
