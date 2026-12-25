import { isMonth } from '@business-software/shared';

/**
 * A month in a page's address, or undefined. Every `validateSearch` names all its keys, also when
 * the value is wrong: the router gives the page the address's own value for a key left out.
 */
export const monthOf = (value: unknown): string | undefined =>
  typeof value === 'string' && isMonth(value) ? value : undefined;
