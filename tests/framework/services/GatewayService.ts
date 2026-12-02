import { expect } from 'vitest';
import { GatewayClient } from '../clients/GatewayClient.js';
import { DataFactory } from '../data/DataFactory.js';
import type { Customer } from './AdminService.js';

export interface Answer {
  requestId: string;
  model: string;
  text: string;
  finishReason: 'stop' | 'length';
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface AskOptions {
  model?: string;
}

export class GatewayService {
  async askQuestion(customer: Customer, question: string, options: AskOptions = {}): Promise<Answer> {
    const payload = DataFactory.chatCompletion({ messages: [{ role: 'user', content: question }] });
    if (options.model) payload.model = options.model;

    const response = await new GatewayClient(customer.apiKey).createChatCompletion(payload);
    expect(response.status, `createChatCompletion: ${JSON.stringify(response.data)}`).toBe(200);

    const { choices, usage } = response.data;
    return {
      requestId: response.headers['x-request-id'],
      model: response.data.model,
      text: choices[0].message.content,
      finishReason: choices[0].finish_reason,
      promptTokens: usage.prompt_tokens,
      completionTokens: usage.completion_tokens,
      totalTokens: usage.total_tokens,
    };
  }
}
