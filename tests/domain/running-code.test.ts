import { describe, expect, it } from 'vitest';
import { nextRunningCode } from '@/domain/running-code';

describe('nextRunningCode', () => {
  it('starts at 001 when there are no codes', () => {
    expect(nextRunningCode([], 'V-')).toBe('V-001');
  });
  it('takes the highest number + 1, not the count', () => {
    expect(nextRunningCode(['V-001', 'V-007', 'V-003'], 'V-')).toBe('V-008');
  });
  it('follows the prefix and padding most codes use', () => {
    expect(nextRunningCode(['SUP0009', 'SUP0012', 'V-002', 'ABC'], 'V-')).toBe('SUP0013');
  });
  it('grows past the padding', () => {
    expect(nextRunningCode(['V-999'], 'V-')).toBe('V-1000');
  });
  it('ignores codes without a number', () => {
    expect(nextRunningCode(['ไทยวัสดุ', 'ABC'], 'C-')).toBe('C-001');
  });
});
