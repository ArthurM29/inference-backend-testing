// Fake deterministic "LLM". Internal API, no auth.
import { z } from 'zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { createServer, start, env, envInt, words, countPromptTokens, ApiError } from '@lab/common';
import { ollamaComplete, ollamaHealthy, ollamaStream } from './ollama.js';

const PORT = envInt('PORT', 8082);
// fake: deterministic word echo (exact token counts, for platform tests). ollama: a real local model.
const ENGINE_MODE = env('ENGINE_MODE', 'fake');
if (ENGINE_MODE !== 'fake' && ENGINE_MODE !== 'ollama') throw new Error(`ENGINE_MODE must be fake or ollama, got ${ENGINE_MODE}`);
const TTFT_MS = envInt('TTFT_MS', 150);
const TOKEN_MS = envInt('TOKEN_MS', 20);
const FAIL_RATE = envInt('FAIL_RATE', 0);
const HANG_RATE = envInt('HANG_RATE', 0);
const MODELS = ['fb-small', 'fb-large'];
const DEFAULT_OUTPUT = 12; // words produced unless the prompt contains !long
const LONG_MARKER = '!long';

const GenerateBody = z.object({
  model: z.string(),
  messages: z.array(z.object({ role: z.string(), content: z.string() })).min(1),
  max_tokens: z.number().int().min(1),
  stream: z.boolean().default(false),
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Repeat the words of the last user message cyclically.
export function complete(messages: { role: string; content: string }[], maxTokens: number) {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user') ?? messages[messages.length - 1];
  const all = words(lastUser.content);
  const long = all.includes(LONG_MARKER);
  let source = all.filter((w) => w !== LONG_MARKER);
  if (source.length === 0) source = ['ok'];
  const count = long ? maxTokens : Math.min(maxTokens, DEFAULT_OUTPUT);
  const tokens = Array.from({ length: count }, (_, i) => source[i % source.length]);
  const finish_reason = long || maxTokens < DEFAULT_OUTPUT ? 'length' : 'stop';
  return { tokens, prompt_tokens: countPromptTokens(messages), completion_tokens: count, finish_reason };
}

const app = createServer('inference-engine');

app.post('/generate', async (req, reply) => {
  const body = GenerateBody.parse(req.body);
  if (!MODELS.includes(body.model)) {
    throw new ApiError(404, 'invalid_request_error', `Model ${body.model} not found`, 'model_not_found', 'model');
  }
  if (HANG_RATE > 0 && Math.random() < HANG_RATE) {
    req.log.warn('injected hang');
    await new Promise(() => {}); // never responds
  }
  if (FAIL_RATE > 0 && Math.random() < FAIL_RATE) {
    req.log.warn('injected failure');
    throw new ApiError(500, 'api_error', 'Injected model failure', 'injected_failure');
  }

  if (ENGINE_MODE === 'ollama') return generateWithOllama(body, req, reply);

  const out = complete(body.messages, body.max_tokens);
  req.log.info({ model: body.model, prompt_tokens: out.prompt_tokens, completion_tokens: out.completion_tokens, stream: body.stream }, 'generate');

  if (!body.stream) {
    await sleep(TTFT_MS + TOKEN_MS * out.tokens.length);
    return {
      content: out.tokens.join(' '),
      prompt_tokens: out.prompt_tokens,
      completion_tokens: out.completion_tokens,
      finish_reason: out.finish_reason,
    };
  }

  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, { 'content-type': 'application/x-ndjson', 'x-request-id': req.id });
  let aborted = false;
  res.on('close', () => { aborted = !res.writableFinished; });
  await sleep(TTFT_MS);
  for (let i = 0; i < out.tokens.length && !aborted; i++) {
    if (i > 0) await sleep(TOKEN_MS);
    res.write(JSON.stringify({ token: out.tokens[i] + ' ' }) + '\n'); // tokens carry their own spacing
  }
  if (aborted) {
    req.log.info('client disconnected during stream');
    return;
  }
  res.end(JSON.stringify({ done: true, prompt_tokens: out.prompt_tokens, completion_tokens: out.completion_tokens, finish_reason: out.finish_reason }) + '\n');
});

const upstream = (err: unknown) =>
  new ApiError(502, 'api_error', `Model backend failed: ${(err as Error).message}`, 'upstream_error');

async function generateWithOllama(body: z.infer<typeof GenerateBody>, req: FastifyRequest, reply: FastifyReply) {
  if (!body.stream) {
    const out = await ollamaComplete(body.model, body.messages, body.max_tokens).catch((err) => { throw upstream(err); });
    req.log.info({ model: body.model, prompt_tokens: out.prompt_tokens, completion_tokens: out.completion_tokens, stream: false }, 'generate');
    return out;
  }

  const lines = ollamaStream(body.model, body.messages, body.max_tokens);
  const first = await lines.next().catch((err) => { throw upstream(err); });
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, { 'content-type': 'application/x-ndjson', 'x-request-id': req.id });
  try {
    if (!first.done) res.write(JSON.stringify(first.value) + '\n');
    for await (const line of lines) {
      if (res.destroyed) break;
      res.write(JSON.stringify(line) + '\n');
    }
  } catch (err) {
    req.log.error({ err: (err as Error).message }, 'ollama stream failed');
  }
  res.end();
}

app.get('/ready', async (_req, reply) => {
  if (ENGINE_MODE === 'fake') return { status: 'ready', checks: { engine: 'fake' } };
  try {
    await ollamaHealthy();
    return { status: 'ready', checks: { engine: 'ollama', ollama: 'ok' } };
  } catch (err) {
    return reply.code(503).send({ status: 'not_ready', checks: { engine: 'ollama', ollama: (err as Error).message } });
  }
});

await start(app, PORT);
