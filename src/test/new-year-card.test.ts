import { describe, expect, it } from 'vitest';
import { newYearShowing } from '@/components/NewYearCard';

describe('New Year 2027 card', () => {
  it('stays hidden on New Year\'s Eve in Lagos', () => {
    expect(newYearShowing(Date.parse('2026-12-31T23:59:00+01:00'))).toBe(false);
  });
  it('shows from midnight Jan 1 to the end of Jan 7, Lagos time', () => {
    expect(newYearShowing(Date.parse('2027-01-01T00:00:00+01:00'))).toBe(true);
    expect(newYearShowing(Date.parse('2027-01-07T23:59:00+01:00'))).toBe(true);
  });
  it('hides itself on Jan 8', () => {
    expect(newYearShowing(Date.parse('2027-01-08T00:00:00+01:00'))).toBe(false);
  });
});
