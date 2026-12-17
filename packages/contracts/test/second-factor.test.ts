import { describe, expect, it } from 'vitest';
import { adminTotpVerifySchema, parseSecondFactor } from '../src';

describe('parseSecondFactor', () => {
  it.each([
    ['123456', { code: '123456' }],
    [' 123 456 ', { code: '123456' }],
    ['3f9a1-c07be', { recoveryCode: '3f9a1-c07be' }],
    ['3F9A1C07BE\n', { recoveryCode: '3F9A1C07BE' }],
    ['12345-67890', { recoveryCode: '12345-67890' }],
  ])('reads %j', (text, expected) => {
    const input = parseSecondFactor(text);
    expect(input).toEqual(expected);
    expect(adminTotpVerifySchema.safeParse(input).success).toBe(true);
  });

  it.each(['', '12345', '1234567', '3f9a1-', '3f9a1-c07be 1d2e3-4f5a6'])('refuses %j', (text) => {
    expect(parseSecondFactor(text)).toBeNull();
  });
});
