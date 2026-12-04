import { Worker } from 'node:worker_threads';
import type { GuestOptions, HostHandler, SandboxResult, WorkerInput } from './sandbox-worker.js';

export type { HostHandler, SandboxResult };

export interface SandboxOptions extends Omit<GuestOptions, 'host'> {
  host?: HostHandler;
}

/** Extra time before the main thread kills a worker that ignores its own deadline. */
const KILL_GRACE_MS = 1000;

/**
 * Runs untrusted JS in QuickJS/WASM inside a worker thread (BR-02). A worker is created for
 * every run and terminated afterwards, so:
 * - the time limit holds even when the guest is stuck in a slow native call, where the
 *   QuickJS interrupt handler is never reached (seen with 'x'.repeat near the memory limit);
 * - the MCP server keeps answering while a script runs;
 * - nothing survives from one run to the next.
 */
export function runInSandbox(code: string, opts: SandboxOptions): Promise<SandboxResult> {
  const started = Date.now();
  const { host, ...guestOpts } = opts;
  const workerFile = import.meta.url.endsWith('.ts') ? './sandbox-worker.ts' : './sandbox-worker.js';
  const input: WorkerInput = { code, opts: guestOpts, hasHost: Boolean(host) };
  // execArgv: [] so flags of the parent process (e.g. --input-type) do not break the worker.
  const worker = new Worker(new URL(workerFile, import.meta.url), { workerData: input, execArgv: [] });

  return new Promise((resolve) => {
    let done = false;
    const fail = (name: string, message: string): SandboxResult => ({
      ok: false,
      error: { name, message },
      logs: [],
      truncated: false,
      ms: Date.now() - started,
    });
    const finish = (result: SandboxResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(
      () => finish(fail('LimitError', `Run stopped: exceeded ${opts.timeoutMs / 1000} s`)),
      opts.timeoutMs + KILL_GRACE_MS,
    );

    worker.on('message', async (msg: { type: string; id?: number; name?: string; args?: unknown[]; result?: SandboxResult }) => {
      if (msg.type === 'done' && msg.result) {
        finish({ ...msg.result, ms: Date.now() - started });
        return;
      }
      if (msg.type === 'host' && host) {
        try {
          const value = await host(msg.name!, msg.args ?? []);
          if (!done) worker.postMessage({ id: msg.id, value });
        } catch (err) {
          const e = err as Error;
          if (!done) worker.postMessage({ id: msg.id, error: { name: e.name || 'Error', message: e.message } });
        }
      }
    });
    worker.on('error', (err) => finish(fail('SandboxError', err.message)));
    worker.on('exit', (exitCode) => finish(fail('SandboxError', `Sandbox stopped unexpectedly (exit ${exitCode})`)));
  });
}
