import { describe, expect, test } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { aiCallError } from '@/server/services/ai-errors';
import { DomainError } from '@/domain/errors';

const headers = new Headers();
const fallback = 'อ่านไม่สำเร็จ';

describe('aiCallError: a failed Claude call becomes a message people can act on', () => {
  test.each([
    ['bad key', new Anthropic.AuthenticationError(401, {}, 'bad key', headers), 'AI_NOT_CONFIGURED'],
    ['no permission', new Anthropic.PermissionDeniedError(403, {}, 'no', headers), 'AI_NOT_CONFIGURED'],
    ['rate limited', new Anthropic.RateLimitError(429, {}, 'slow down', headers), 'AI_BUSY'],
    ['server error', new Anthropic.InternalServerError(500, {}, 'boom', headers), 'AI_DOWN'],
    ['overloaded', Anthropic.APIError.generate(529, { type: 'error', error: { type: 'overloaded_error' } }, 'overloaded', headers), 'AI_DOWN'],
    ['timed out', new Anthropic.APIConnectionTimeoutError({ message: 'timeout' }), 'AI_TIMEOUT'],
    ['no connection', new Anthropic.APIConnectionError({ message: 'ECONNRESET' }), 'AI_UNREACHABLE'],
    ['anything else', new Error('weird'), 'AI_FAILED'],
  ])('%s', (_name, err, code) => {
    const out = aiCallError(err, fallback);
    expect(out).toBeInstanceOf(DomainError);
    expect(out.code).toBe(code);
    expect(out.message).toMatch(/[ก-๙]/); // always Thai, never the raw API text
  });

  test('the outage message says it is not the ERP and offers doing it by hand', () => {
    expect(aiCallError(new Anthropic.InternalServerError(503, {}, 'x', headers), fallback).message).toContain('ไม่ใช่ปัญหาของระบบ K Tec');
  });

  test('unexpected errors use the task-specific message', () => {
    expect(aiCallError(new Error('x'), fallback).message).toBe(fallback);
  });
});
