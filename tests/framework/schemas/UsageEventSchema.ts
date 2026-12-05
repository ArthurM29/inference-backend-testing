import { z } from 'zod';

// Expected body of a usage event the gateway publishes to RabbitMQ, owned by QA.
// Source: R5.1 (what each usage record must contain) and the event format in BUILD_SPEC.md
// ("Usage event"), not the gateway's code. This is the contract billing-service depends on.
// Extra fields are allowed.

const TokenCount = z.number().int().nonnegative();

export const UsageEventSchema = z.object({
  event_id: z.string().uuid(), // billing skips ids it has seen (R5.5), so it must be unique per event
  request_id: z.string().min(1),
  org_id: z.string().uuid(),
  credential_type: z.enum(['api_key', 'oauth']),
  credential_id: z.string().min(1), // the API key's id, or the OAuth client's id
  model: z.string().min(1),
  prompt_tokens: TokenCount,
  completion_tokens: TokenCount,
  total_tokens: TokenCount,
  stream: z.boolean(),
  created_at: z.string().datetime({ offset: true }), // ISO time the request started (R5.1 "request time")
});
