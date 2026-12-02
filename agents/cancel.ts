import { AsyncLocalStorage } from "node:async_hooks";
import { ActionError } from "@agents/actions-error";

/**
 * Cancellation for long-running work (the Stop button). A job runs inside `withCancel(signal, …)`; every model call
 * made anywhere below it (chatJson) picks the signal up from async context, so it doesn't have to be threaded through
 * the agent, the designer and the actions. Actions call `throwIfCancelled()` before they save, so a stopped job never
 * writes a half-finished result.
 */
const store = new AsyncLocalStorage<AbortSignal>();

/** The work was stopped by the user: an ActionError, so routes show the message and nothing else happens. */
export class CancelledError extends ActionError {
  constructor() {
    super("Stopped. Nothing from this step was saved.");
    this.name = "CancelledError";
  }
}

export const withCancel = <T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> => store.run(signal, fn);
export const currentSignal = (): AbortSignal | undefined => store.getStore();
export const isCancelled = () => !!store.getStore()?.aborted;
export function throwIfCancelled() {
  if (isCancelled()) throw new CancelledError();
}
