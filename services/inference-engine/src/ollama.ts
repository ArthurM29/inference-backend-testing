// Real model backend: a local Ollama server (https://ollama.com), used when ENGINE_MODE=ollama.
// Both lab model names (fb-small, fb-large) map to one local model, OLLAMA_MODEL.
import { env } from '@lab/common';

const OLLAMA_URL = env('OLLAMA_URL', 'http://localhost:11434');
const OLLAMA_MODEL = env('OLLAMA_MODEL', 'qwen2.5:0.5b');

type Message = { role: string; content: string };
type FinishReason = 'stop' | 'length';

// One line of Ollama's /api/chat response (the whole body when not streaming).
type ChatLine = {
  message?: { content: string };
  done: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
};

const finishReason = (line: ChatLine): FinishReason => (line.done_reason === 'length' ? 'length' : 'stop');

function chat(messages: Message[], maxTokens: number, stream: boolean) {
  return fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: OLLAMA_MODEL, messages, stream, options: { num_predict: maxTokens } }),
  });
}

export async function ollamaHealthy(): Promise<void> {
  const res = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(2000) });
  if (!res.ok) throw new Error(`ollama status ${res.status}`);
}

export async function ollamaComplete(messages: Message[], maxTokens: number) {
  const res = await chat(messages, maxTokens, false);
  if (!res.ok) throw new Error(`ollama status ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as ChatLine;
  return {
    content: body.message?.content ?? '',
    prompt_tokens: body.prompt_eval_count ?? 0,
    completion_tokens: body.eval_count ?? 0,
    finish_reason: finishReason(body),
  };
}

// Yields { token } for each piece of text, then a final { done, usage }.
export async function* ollamaStream(messages: Message[], maxTokens: number) {
  const res = await chat(messages, maxTokens, true);
  if (!res.ok || !res.body) throw new Error(`ollama status ${res.status}`);

  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const raw = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!raw) continue;
      const line = JSON.parse(raw) as ChatLine;
      if (line.message?.content) yield { token: line.message.content };
      if (line.done) {
        yield {
          done: true as const,
          prompt_tokens: line.prompt_eval_count ?? 0,
          completion_tokens: line.eval_count ?? 0,
          finish_reason: finishReason(line),
        };
        return;
      }
    }
  }
}
