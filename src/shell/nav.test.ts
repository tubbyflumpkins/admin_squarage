import { isActive, navFor } from './nav'

test('creator gets three items, admin seven', () => { expect(navFor('creator').map((i) => i.label)).toEqual(['Home', 'Projects', 'Calendar']); expect(navFor('admin').map((i) => i.label)).toEqual(['Home', 'Projects', 'Calendar', 'Orders', 'Products', 'Expenses', 'Emails']) })
test('isActive', () => { expect(isActive('/', '/')).toBe(true); expect(isActive('/', '/projects')).toBe(false); expect(isActive('/orders', '/orders/123')).toBe(true); expect(isActive('/orders', '/orders-old')).toBe(false) })
