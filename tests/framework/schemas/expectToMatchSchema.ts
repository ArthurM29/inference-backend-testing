import { expect } from 'vitest';
import type { ZodTypeAny } from 'zod';

// Fails with every mismatch listed by path, e.g. "data.0.created: Required".
export function expectToMatchSchema(schema: ZodTypeAny, data: unknown): void {
  const result = schema.safeParse(data);
  const problems = result.success
    ? ''
    : result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
  expect(result.success, `Response does not match the schema:\n${problems}`).toBe(true);
}
