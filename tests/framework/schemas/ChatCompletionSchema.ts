import { z } from 'zod';

// Expected response of POST /v1/chat/completions (not streamed), owned by QA.
// Source: R3.1 (OpenAI-compatible), R3.4 and OpenAI's "chat completion object" reference,
// not docs/openapi.json. Extra fields are allowed: OpenAI clients ignore fields they don't know.

const TokenCount = z.number().int().nonnegative();

export const ChatCompletionSchema = z.object({
  id: z.string().min(1),
  object: z.literal('chat.completion'),
  created: z.number().int(), // Unix timestamp, seconds
  model: z.string().min(1),
  choices: z
    .array(
      z.object({
        index: z.number().int().nonnegative(),
        message: z.object({
          role: z.literal('assistant'),
          content: z.string(),
        }),
        finish_reason: z.enum(['stop', 'length']), // R3.4
      }),
    )
    .min(1),
  usage: z.object({
    prompt_tokens: TokenCount,
    completion_tokens: TokenCount,
    total_tokens: TokenCount,
  }),
});
