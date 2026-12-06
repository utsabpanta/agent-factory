import { InvalidArgumentError } from 'commander';

/**
 * Numeric option parsers that refuse anything but a finite number in range.
 * `Number('abc')` is NaN, and NaN makes every comparison false: a NaN
 * threshold ships everything and a NaN spend cap never trips.
 */
function numeric(opts: { integer?: boolean; min: number; max?: number; minExclusive?: boolean }) {
  return (raw: string): number => {
    const n = Number(raw);
    const tooLow = opts.minExclusive ? n <= opts.min : n < opts.min;
    if (raw.trim() === '' || !Number.isFinite(n) || (opts.integer && !Number.isInteger(n)) || tooLow || (opts.max !== undefined && n > opts.max)) {
      const range = `${opts.minExclusive ? 'greater than' : 'at least'} ${opts.min}${opts.max !== undefined ? ` and at most ${opts.max}` : ''}`;
      throw new InvalidArgumentError(`expected ${opts.integer ? 'a whole number' : 'a number'} ${range}, got "${raw}"`);
    }
    return n;
  };
}

export const parseRate = numeric({ min: 0, minExclusive: true, max: 1 });
export const parseUsd = numeric({ min: 0, minExclusive: true });
export const parseCount = numeric({ integer: true, min: 1 });
export const parseRepairs = numeric({ integer: true, min: 0 });
