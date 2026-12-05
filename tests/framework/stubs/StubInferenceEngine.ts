import nock from 'nock';

export interface StubAnswerOptions {
  text?: string;
  promptTokens?: number;
  completionTokens?: number;
  finishReason?: 'stop' | 'length';
  delayMs?: number;
}

// Stubs the inference-engine with Nock: ready-made answers chosen by the test, for a gateway running in
// the test's process (InProcessGateway).
// Each method sets the answer to the next call to POST /generate only.
export class StubInferenceEngine {
  readonly url = 'http://inference-engine.stub';

  failsWithStatus(status: number): void {
    // The engine's own error format (the gateway ignores the body and answers the customer with its own error)
    nock(this.url).post('/generate').reply(status, {
      error: { message: 'Model backend error', type: 'api_error', param: null, code: 'model_error' },
    });
  }

  answers(options: StubAnswerOptions = {}): void {
    const { text = 'one two', promptTokens = 6, completionTokens = 2, finishReason = 'stop', delayMs = 0 } = options;
    nock(this.url)
      .post('/generate')
      .delay(delayMs)
      .reply(200, { content: text, prompt_tokens: promptTokens, completion_tokens: completionTokens, finish_reason: finishReason });
  }

  reset(): void {
    nock.cleanAll();
  }
}
