import type { AxiosRequestConfig } from 'axios';
import { BaseClient } from './BaseClient.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionPayload {
  model: string;
  messages: ChatMessage[];
  max_tokens?: number;
  temperature?: number;
  stream?: boolean;
  stream_options?: { include_usage?: boolean };
}

export interface Model {
  id: string;
  object: 'model';
  owned_by: string;
}

export interface ModelList {
  object: 'list';
  data: Model[];
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ChatCompletion {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: { index: number; message: ChatMessage; finish_reason: 'stop' | 'length' }[];
  usage: Usage;
}

// One server-sent event of a streamed answer (R3.5).
export interface ChatCompletionChunk {
  id: string;
  object: 'chat.completion.chunk';
  created: number;
  model: string;
  choices: { index: number; delta: Partial<ChatMessage>; finish_reason: 'stop' | 'length' | null }[];
  usage?: Usage;
}

// Client for the gateway, acting as one customer (API key or access token).
export class GatewayClient extends BaseClient {
  constructor(credential: string, gatewayUrl = process.env.GATEWAY_URL ?? 'http://localhost:8080') {
    super(gatewayUrl, { Authorization: `Bearer ${credential}` });
  }

  listModels(config?: AxiosRequestConfig) {
    return this.http.get<ModelList>('/v1/models', config);
  }

  createChatCompletion(payload: ChatCompletionPayload, config?: AxiosRequestConfig) {
    return this.http.post<ChatCompletion>('/v1/chat/completions', payload, config);
  }

  // Sends the question with stream: true and returns the raw event stream as text, once it has ended.
  // Read it with parseChatCompletionStream (helpers/serverSentEvents.ts).
  streamChatCompletion(payload: ChatCompletionPayload, config?: AxiosRequestConfig) {
    return this.http.post<string>('/v1/chat/completions', { ...payload, stream: true }, { responseType: 'text', ...config });
  }
}
