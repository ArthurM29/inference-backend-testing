import { expect } from 'vitest';

// Custom matchers, registered for every test file by tests/framework/setup.ts.

declare module 'vitest' {
  interface Matchers<R extends void | Promise<void> = void | Promise<void>, T = unknown> {
    // Passes when the number differs from `expected` by at most `tolerance`, e.g. timing checks:
    // expect(retryAfter).toBeCloseWithTolerance(15, 1) passes for 14 to 16.
    toBeCloseWithTolerance(expected: number, tolerance: number): R;
  }
}

expect.extend({
  toBeCloseWithTolerance(received: number, expected: number, tolerance: number) {
    const difference = Math.abs(received - expected);
    return {
      pass: difference <= tolerance,
      message: () =>
        `expected ${received} ${this.isNot ? 'not ' : ''}to be within ${tolerance} of ${expected} (difference: ${difference})`,
    };
  },
});
