import type { AxiosRequestConfig } from 'axios';
import { BaseClient } from './BaseClient.js';
import type { ChatMessage } from './GatewayClient.js';

// The inference-engine's internal API (BUILD_SPEC.md section 5). Only the gateway calls it, so it is
// not in docs/openapi.json, and it has no authentication.
export interface GenerationPayload {
  model: string;
  messages: ChatMessage[];
  max_tokens: number;
  stream: boolean;
}

export interface Generation {
  content: string;
  prompt_tokens: number;
  completion_tokens: number;
  finish_reason: 'stop' | 'length';
}

// One line of a streamed generation: a word, or the final line with the token counts.
export type GenerationStreamLine =
  | { token: string }
  | { done: true; prompt_tokens: number; completion_tokens: number; finish_reason: 'stop' | 'length' };

export interface EngineReadiness {
  status: string;
  checks: { engine: 'fake' | 'ollama' };
}

export class InferenceEngineClient extends BaseClient {
  constructor() {
    super(process.env.INFERENCE_ENGINE_URL ?? 'http://localhost:8082');
  }

  generate(payload: GenerationPayload, config?: AxiosRequestConfig) {
    return this.http.post<Generation>('/generate', { ...payload, stream: false }, config);
  }

  // Returns the raw stream as text, once it has ended. Read it with parseNewlineDelimitedJson.
  streamGeneration(payload: GenerationPayload, config?: AxiosRequestConfig) {
    return this.http.post<string>('/generate', { ...payload, stream: true }, { responseType: 'text', ...config });
  }

  getReadiness(config?: AxiosRequestConfig) {
    return this.http.get<EngineReadiness>('/ready', config);
  }
}
