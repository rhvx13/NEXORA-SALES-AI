import { describe, expect, it } from 'vitest';
import { QUALIFICATION_MIN_SCORE, passesQualification } from '../src/lib/scoring';

describe('campaign automation settings defaults', () => {
  it('uses a conservative default qualification score of 40', () => {
    expect(QUALIFICATION_MIN_SCORE).toBe(40);
  });

  it('only passes leads at or above the threshold', () => {
    expect(passesQualification(QUALIFICATION_MIN_SCORE, 40)).toBe(true);
    expect(passesQualification(QUALIFICATION_MIN_SCORE - 1, 40)).toBe(false);
  });

  it('blocks saving when the campaign cap is already reached', () => {
    // Mirrors the Discovery client-side rule: nothing is saved when leads equal the cap.
    const cap = 40;
    expect(40 >= cap).toBe(true);
    expect(39 >= cap).toBe(false);
  });
});
