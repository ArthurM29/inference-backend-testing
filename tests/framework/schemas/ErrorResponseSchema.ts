import { z } from 'zod';

// Expected body of every error response, owned by QA.
// Source: R3.8 and OpenAI's error format: {"error": {"message", "type", "param", "code"}}.
export const ErrorResponseSchema = z.object({
  error: z.object({
    message: z.string().min(1),
    type: z.string().min(1),
    param: z.string().nullable(),
    code: z.string().nullable(),
  }),
});
