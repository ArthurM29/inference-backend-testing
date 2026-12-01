import { z } from 'zod';

// Expected response of GET /v1/models, owned by QA.
// Source: R3.1 (OpenAI-compatible) and OpenAI's "List models" reference,
// not docs/openapi.json, so a mistake in the code and the spec together still fails.
// Extra fields are allowed: OpenAI clients ignore fields they don't know.

export const ModelSchema = z.object({
  id: z.string().min(1),
  object: z.literal('model'),
  created: z.number().int(), // Unix timestamp, seconds
  owned_by: z.string().min(1),
});

export const ModelListSchema = z.object({
  object: z.literal('list'),
  data: z.array(ModelSchema).min(1),
});
