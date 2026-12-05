import nock from 'nock';
import type { GenerationPayload } from '../clients/InferenceEngineClient.js';

export interface StubAnswerOptions {
  text?: string;
  promptTokens?: number;
  completionTokens?: number;
  finishReason?: 'stop' | 'length';
  delayMs?: number;
}

// Stubs the inference-engine with Nock: ready-made answers chosen by the test, for a gateway running in
// the test's process (InProcessGateway). Answers streamed requests in the engine's line-per-word format.
// Each method sets the answer to every call to POST /generate, replacing the previous one, and forgets
// the requests received so far.
export class StubInferenceEngine {
  readonly url = 'http://inference-engine.stub';
  private received: GenerationPayload[] = [];

  failsWithStatus(status: number): void {
    this.reset();
    nock(this.url)
      .post('/generate')
      .times(Infinity)
      .reply((_uri, body) => {
        this.received.push(body as GenerationPayload);
        // The engine's own error format (the gateway ignores the body and answers the customer with its own error)
        return [status, { error: { message: 'Model backend error', type: 'api_error', param: null, code: 'model_error' } }];
      });
  }

  // Pass a function to answer each request differently, e.g. (request) => ({ completionTokens: request.max_tokens }).
  answers(options: StubAnswerOptions | ((request: GenerationPayload) => StubAnswerOptions) = {}): void {
    const delayMs = typeof options === 'function' ? 0 : (options.delayMs ?? 0);
    this.reset();
    nock(this.url)
      .post('/generate')
      .times(Infinity)
      .delay(delayMs)
      .reply((_uri, body) => {
        const request = body as GenerationPayload;
        this.received.push(request);
        const answer = typeof options === 'function' ? options(request) : options;
        const { text = 'one two', promptTokens = 6, completionTokens = 2, finishReason = 'stop' } = answer;
        if (!request.stream) {
          return [200, { content: text, prompt_tokens: promptTokens, completion_tokens: completionTokens, finish_reason: finishReason }];
        }
        // The engine's stream: one line per word, then a line with the counts. Words carry the space before
        // them (" two"), as real models send them, so the pieces join into the same text.
        const words = text.split(' ').map((word, index) => (index === 0 ? word : ` ${word}`));
        const lines = [
          ...words.map((word) => ({ token: word })),
          { done: true, prompt_tokens: promptTokens, completion_tokens: completionTokens, finish_reason: finishReason },
        ];
        return [200, lines.map((line) => JSON.stringify(line)).join('\n') + '\n', { 'content-type': 'application/x-ndjson' }];
      });
  }

  // What the gateway sent to the engine, in order.
  requestsReceived(): GenerationPayload[] {
    return [...this.received];
  }

  reset(): void {
    nock.cleanAll();
    this.received = [];
  }
}
