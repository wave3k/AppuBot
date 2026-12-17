import { describe, expect, it } from 'vitest';
import { activeHoursOf, activeHoursSpan } from './proactive';


describe('active hours', () => {
  const profile = (hours: number[], each = 10) => Array.from({ length: 24 }, (_, h) => (hours.includes(h) ? each : 0));

  it('knows nothing from a handful of messages', () => {
    expect(activeHoursOf(profile([10], 1))).toBeNull();
  });

  it('opens the hours the person writes in, and the hour before', () => {
    const a = activeHoursOf(profile([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]))!;
    expect(a[15]).toBe(true);
    expect(a[9]).toBe(true);
    expect(a[3]).toBe(false);
    expect(a[23]).toBe(false);
  });

  it('runs over midnight for a night owl', () => {
    const a = activeHoursOf(profile([20, 21, 22, 23, 0, 1, 2]))!;
    expect(a[0]).toBe(true);
    expect(a[12]).toBe(false);
    expect(activeHoursSpan(a)).toEqual({ from: 18, to: 4 });
  });

  it('has no rhythm for someone who writes at every hour alike', () => {
    expect(activeHoursOf(profile(Array.from({ length: 24 }, (_, h) => h)))).toBeNull();
  });
});
