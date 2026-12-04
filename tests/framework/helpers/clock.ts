export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function secondsLeftInMinute(): number {
  return 60 - (Date.now() / 1000) % 60;
}

// Rate limits count per calendar minute (R4.1) and reset at :00. A test that needs several
// questions in the same minute calls this first: if the minute is about to end, it waits for
// the next one, so the reset can't happen in the middle of the test.
// Uses the test machine's clock, which is the gateway's clock when the stack runs locally.
export async function waitIfMinuteEndsWithin(seconds: number): Promise<void> {
  const left = secondsLeftInMinute();
  if (left < seconds) await sleep(left * 1000 + 100);
}

// Calls `find` until it returns a value that isn't null, every `intervalMs`. Throws, naming what was awaited,
// if nothing is found within `timeoutMs`. For results that appear asynchronously (e.g. after a queue).
export async function waitUntilFound<T>(
  description: string,
  find: () => Promise<T | null>,
  { timeoutMs = 5000, intervalMs = 100 } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await find();
    if (found !== null) return found;
    await sleep(intervalMs);
  }
  throw new Error(`${description}: not found within ${timeoutMs} ms`);
}
