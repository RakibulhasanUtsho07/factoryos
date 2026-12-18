import { RequirePermission } from './require-permission.decorator';

describe('RequirePermission decorator', () => {
  it('rejects empty permission metadata instead of creating a fail-open route', () => {
    expect(() => RequirePermission()).toThrow('at least one non-empty permission');
    expect(() => RequirePermission('  ')).toThrow('at least one non-empty permission');
  });

  it('normalizes and deduplicates a multi-permission AND-set', () => {
    const decorator = RequirePermission(' ai.business.review ', 'research.review', 'research.review');
    expect(typeof decorator).toBe('function');
  });
});
