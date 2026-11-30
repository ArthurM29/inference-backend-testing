// HTTP client for inference-engine.
import { ApiError, env } from '@lab/common';

const WORKER_URL = env('INFERENCE_ENGINE_URL', 'http://localhost:8082');

export type GenerateInput = { model: string; messages: { role: string; content: string }[]; max_tokens: number; stream: boolean };
export type GenerateResult = { content: string; prompt_tokens: number; completion_tokens: number; finish_reason: 'stop' | 'length' };
export type StreamLine = { token: string } | { done: true; prompt_tokens: number; completion_tokens: number; finish_reason: 'stop' | 'length' };

const upstreamError = () => new ApiError(502, 'api_error', 'The model backend returned an error', 'upstream_error');
const timeoutError = () => new ApiError(504, 'api_error', 'The model backend did not respond in time', 'upstream_timeout');

export async function workerHealthy(): Promise<void> {
  const res = await fetch(`${WORKER_URL}/health`, { signal: AbortSignal.timeout(2000) });
  if (!res.ok) throw new Error(`status ${res.status}`);
}

function post(input: GenerateInput, requestId: string, signal: AbortSignal) {
  return fetch(`${WORKER_URL}/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-request-id': requestId },
    body: JSON.stringify(input),
    signal,
  });
}

export async function generate(input: GenerateInput, requestId: string, timeoutMs: number): Promise<GenerateResult> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await post({ ...input, stream: false }, requestId, ac.signal);
    if (!res.ok) throw upstreamError();
    return (await res.json()) as GenerateResult;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw ac.signal.aborted ? timeoutError() : upstreamError();
  } finally {
    clearTimeout(timer);
  }
}

// Starts a streaming generation. The timeout covers the wait for the first line only;
// once tokens flow, the caller owns the stream (and can abort it via `abort`).
export async function generateStream(input: GenerateInput, requestId: string, timeoutMs: number) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await post({ ...input, stream: true }, requestId, ac.signal);
    if (!res.ok || !res.body) throw upstreamError();
    const lines = readLines(res.body);
    const first = await lines.next();
    if (first.done) throw upstreamError();
    clearTimeout(timer);
    return { first: first.value, rest: lines, abort: () => ac.abort() };
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof ApiError) throw err;
    throw ac.signal.aborted ? timeoutError() : upstreamError();
  }
}

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamLine> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) yield JSON.parse(line) as StreamLine;
    }
  }
  if (buffer.trim()) yield JSON.parse(buffer) as StreamLine;
}
