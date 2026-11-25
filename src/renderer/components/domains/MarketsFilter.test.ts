import { describe, expect, it } from 'vitest';
import {
  NO_MARKETS_FILTER,
  marketsFilterForView,
  type MarketsFilterValue,
} from './MarketsFilter';

const value = (over: Partial<MarketsFilterValue> = {}): MarketsFilterValue => ({
  ...NO_MARKETS_FILTER,
  ...over,
});

describe('marketsFilterForView', () => {
  it('selects Active when opening Listings', () => {
    expect(marketsFilterForView(value(), 'listings').states).toEqual([
      'active',
    ]);
  });

  it('leaves an Active filter alone, without a second Active', () => {
    const current = value({
      states: ['active'],
      markets: ['afternic'],
      min: '10',
    });
    expect(marketsFilterForView(current, 'listings')).toBe(current);
  });

  it('adds Active beside statuses already chosen', () => {
    const current = value({ states: ['pending'], comparisons: ['below'] });
    expect(marketsFilterForView(current, 'listings')).toEqual({
      ...current,
      states: ['pending', 'active'],
    });
  });

  it('takes Active off for Owned and Archive and keeps the rest', () => {
    const current = value({
      states: ['pending', 'active'],
      markets: ['atom'],
      max: '500',
    });
    for (const view of ['owned', 'archive'] as const) {
      expect(marketsFilterForView(current, view)).toEqual({
        ...current,
        states: ['pending'],
      });
    }
  });

  it('leaves a filter with no Active status as it is', () => {
    const current = value({ states: ['none'], min: '1' });
    expect(marketsFilterForView(current, 'owned')).toBe(current);
    expect(marketsFilterForView(current, 'archive')).toBe(current);
  });
});
