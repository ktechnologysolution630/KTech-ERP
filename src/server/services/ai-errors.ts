import Anthropic from '@anthropic-ai/sdk';
import { DomainError } from '@/domain/errors';

/**
 * Turns a failed Claude API call into a message the person at the screen can act on. The SDK has
 * already retried what is worth retrying (rate limits, overload, 5xx, dropped connections); what is
 * left here is the final answer, so each kind of failure says whether to wait, retry or do it by hand.
 * `fallback` is the task-specific "it did not work" message used for anything unexpected.
 */
export function aiCallError(err: unknown, fallback: string): DomainError {
  if (err instanceof DomainError) return err;
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new DomainError('AI_NOT_CONFIGURED', 'API key ของ AI ไม่ถูกต้องหรือหมดสิทธิ์ กรุณาแจ้งผู้ดูแลระบบ', 400);
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new DomainError('AI_BUSY', 'AI มีคิวเต็ม กรุณารอสักครู่แล้วลองใหม่', 400);
  }
  // Checked before APIConnectionError, which it extends
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return new DomainError('AI_TIMEOUT', 'AI ใช้เวลานานเกินไป กรุณาลองใหม่ด้วยไฟล์หรือจำนวนหน้าที่น้อยลง', 400);
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new DomainError('AI_UNREACHABLE', 'ติดต่อบริการ AI ไม่ได้ในขณะนี้ กรุณาลองใหม่ในอีกสักครู่ หรือกรอกข้อมูลเอง', 400);
  }
  if (err instanceof Anthropic.InternalServerError || (err instanceof Anthropic.APIError && err.status === 529)) {
    return new DomainError(
      'AI_DOWN',
      'บริการ AI ขัดข้องชั่วคราว (ไม่ใช่ปัญหาของระบบ K Tec) กรุณาลองใหม่ในอีก 2-3 นาที หรือกรอกข้อมูลเอง',
      400,
    );
  }
  return new DomainError('AI_FAILED', fallback, 400);
}
