import type { ChatCompletionChunk } from '../clients/GatewayClient.js';

export interface ChatCompletionStream {
  chunks: ChatCompletionChunk[]; // every event except the final [DONE], in order
  endsWithDone: boolean; // the last event is `data: [DONE]`
}

// Splits a server-sent event stream into its `data:` payloads, in order.
// Events are separated by a blank line; each line we care about is `data: <payload>`.
export function parseServerSentEvents(body: string): string[] {
  return body
    .split('\n\n')
    .map((event) => event.trim())
    .filter((event) => event.startsWith('data: '))
    .map((event) => event.slice('data: '.length));
}

export function parseChatCompletionStream(body: string): ChatCompletionStream {
  const events = parseServerSentEvents(body);
  return {
    chunks: events.filter((data) => data !== '[DONE]').map((data) => JSON.parse(data) as ChatCompletionChunk),
    endsWithDone: events.at(-1) === '[DONE]',
  };
}
