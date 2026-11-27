import { after } from 'next/server';

/**
 * Schedule non-critical post-write work (pipeline board sync, activity logs)
 * after the HTTP response is sent when inside a Next.js request scope,
 * falling back to fire-and-forget in scripts and unit tests.
 */
export function runInBackground(task: () => Promise<unknown>): void {
  const safeTask = async () => {
    try {
      await task();
    } catch (error) {
      console.error('[background] task failed:', error);
    }
  };

  try {
    after(safeTask);
  } catch {
    void safeTask();
  }
}
