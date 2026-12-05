import { beforeAll, describe, expect, it } from 'vitest';
import { InferenceEngineClient, type GenerationStreamLine } from '../../../framework/clients/InferenceEngineClient.js';
import { DataFactory } from '../../../framework/data/DataFactory.js';
import { parseNewlineDelimitedJson } from '../../../framework/helpers/newlineDelimitedJson.js';

// The inference-engine writes the answer and counts its tokens; the gateway passes those counts on to the
// customer and to billing without checking them. Its API is internal (BUILD_SPEC.md section 5); the
// answers and counts follow the lab model rules (R3.9), which hold only with ENGINE_MODE=fake.
describe('inference-engine: POST /generate', () => {
  const engine = new InferenceEngineClient();

  beforeAll(async () => {
    const readiness = await engine.getReadiness();
    expect(readiness.data.checks.engine, 'these tests need ENGINE_MODE=fake').toBe('fake');
  });

  it('answers by repeating the words of the last user message, with the token counts of the question and answer (R3.9)', async () => {
    const generation = DataFactory.generation({
      messages: [
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'hello big world' },
      ],
      max_tokens: 20,
    });

    const response = await engine.generate(generation);

    expect(response.status).toBe(200);
    expect(response.data).toEqual({
      content: 'hello big world hello big world hello big world hello big world', // 12 words
      prompt_tokens: 2 + 3 + 3 * 2, // the words of both messages, plus 3 per message
      completion_tokens: 12,
      finish_reason: 'stop',
    });
  });

  it('stops at max_tokens and reports finish_reason "length" when max_tokens is under 12 (R3.9)', async () => {
    const generation = DataFactory.generation({ messages: [{ role: 'user', content: 'one two three' }], max_tokens: 4 });

    const response = await engine.generate(generation);

    expect(response.status).toBe(200);
    expect(response.data).toEqual({
      content: 'one two three one',
      prompt_tokens: 3 + 3,
      completion_tokens: 4,
      finish_reason: 'length',
    });
  });

  it('answers from the last user message when the conversation has several messages, counting the words of all of them (R3.9)', async () => {
    const generation = DataFactory.generation({
      messages: [
        { role: 'user', content: 'red green blue' },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'one two three four five' },
      ],
      max_tokens: 20,
    });

    const response = await engine.generate(generation);

    expect(response.status).toBe(200);
    expect(response.data).toEqual({
      content: 'one two three four five one two three four five one two',
      prompt_tokens: 3 + 1 + 5 + 3 * 3,
      completion_tokens: 12,
      finish_reason: 'stop',
    });
  });

  it('writes exactly max_tokens words, beyond 12, when the message contains !long (R3.9)', async () => {
    const generation = DataFactory.generation({ messages: [{ role: 'user', content: 'alpha beta !long' }], max_tokens: 20 });

    const response = await engine.generate(generation);

    expect(response.status).toBe(200);
    expect(response.data).toEqual({
      content: 'alpha beta '.repeat(10).trim(),
      prompt_tokens: 3 + 3,
      completion_tokens: 20,
      finish_reason: 'length',
    });
  });

  // The gateway passes each word on unchanged, so the words must carry the space before them (" two"),
  // as real models send them, for the pieces to join into the normal answer's text (R3.5).
  // BUILD_SPEC.md section 5 only says "word"; open question for the developers.
  // Known bug: each word is sent with a space after it instead ("one ", "two "), so the customer's joined
  // streamed text ends with an extra space.
  // Remove `.fails` once fixed; Vitest reports this test as failing as soon as it passes.
  it.fails('streams the answer one word per line, then a final line with the token counts (R3.9)', async () => {
    const generation = DataFactory.generation({ messages: [{ role: 'user', content: 'one two three' }], max_tokens: 4 });

    const response = await engine.streamGeneration(generation);
    const lines = parseNewlineDelimitedJson<GenerationStreamLine>(response.data);

    expect(response.status).toBe(200);
    expect(lines).toEqual([
      { token: 'one' },
      { token: ' two' },
      { token: ' three' },
      { token: ' one' },
      { done: true, prompt_tokens: 3 + 3, completion_tokens: 4, finish_reason: 'length' },
    ]);
  });

  it('returns 404 in the OpenAI error format when the model is unknown', async () => {
    const generation = DataFactory.generation({ model: 'fb-unknown' });

    const response = await engine.generate(generation);

    expect(response.status).toBe(404);
    expect(response.data).toEqual({
      error: { type: 'invalid_request_error', code: 'model_not_found', param: 'model', message: 'Model fb-unknown not found' },
    });
  });
});
