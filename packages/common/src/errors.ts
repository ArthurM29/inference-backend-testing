import type { FastifyReply } from 'fastify';
import { ZodError } from 'zod';

// OpenAI-style error: {"error":{"message","type","param","code"}}
export class ApiError extends Error {
  status: number;
  type: string;
  code: string | null;
  param: string | null;
  headers: Record<string, string>;
  constructor(status: number, type: string, message: string, code: string | null = null, param: string | null = null, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.type = type;
    this.code = code;
    this.param = param;
    this.headers = headers;
  }
}

export function errorBody(type: string, message: string, code: string | null = null, param: string | null = null) {
  return { error: { message, type, param, code } };
}

export function sendError(reply: FastifyReply, status: number, type: string, message: string, code: string | null = null, param: string | null = null) {
  return reply.code(status).send(errorBody(type, message, code, param));
}

export function fromZod(err: ZodError): ApiError {
  const issue = err.issues[0];
  const param = issue && issue.path.length ? issue.path.join('.') : null;
  const message = issue ? (param ? `${param}: ${issue.message}` : issue.message) : 'Invalid request';
  return new ApiError(400, 'invalid_request_error', message, 'invalid_request', param);
}
