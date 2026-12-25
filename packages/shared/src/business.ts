// Business types, their feature presets, GST statuses and permission names (Module 00 #1–6,
// #17). Shared by the API, the database checks and the screens.

export const BUSINESS_TYPES = ['kirana', 'medical', 'clothing', 'electronics', 'hardware'] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

/** Every feature a business can switch on or off (Module 00's preset table). */
export const FEATURES = [
  'loose_weight',
  'expiry_dates',
  'udhaar_prominent',
  'batches',
  'mrp',
  'expiry_alerts',
  'variants',
  'exchanges',
  'barcode_labels',
  'serial_numbers',
  'warranty',
  'service_items',
  'multiple_units',
  'wholesale_price',
  'large_credit',
] as const;
export type Feature = (typeof FEATURES)[number];

/**
 * Switches for features P1.10 builds (`00` #62): Settings shows them as "Coming later" and
 * can't change them, but the stored choices are kept and still sent back on every save.
 */
export const DEFERRED_FEATURES: readonly Feature[] = [
  'batches',
  'expiry_dates',
  'expiry_alerts',
  'variants',
  'serial_numbers',
  'warranty',
];

/**
 * What each business type switches on at signup (#1). The owner can change any later (#3).
 * Each list is in `FEATURES` order, the order settings saves in, so a first save of the same
 * features isn't logged as a change.
 */
export const FEATURE_PRESETS: Record<BusinessType, readonly Feature[]> = {
  kirana: ['loose_weight', 'expiry_dates', 'udhaar_prominent'],
  medical: ['expiry_dates', 'batches', 'mrp', 'expiry_alerts'],
  clothing: ['variants', 'exchanges', 'barcode_labels'],
  electronics: ['serial_numbers', 'warranty', 'service_items'],
  hardware: ['multiple_units', 'wholesale_price', 'large_credit'],
};

/** #6: not registered → plain bill; regular → tax invoice; composition → bill of supply. */
export const GST_STATUSES = ['unregistered', 'regular', 'composition'] as const;
export type GstStatus = (typeof GST_STATUSES)[number];

/**
 * Every permission a route can require (ADR 0036). The owner has all of them; a staff login
 * holds `session.own` plus the switches the owner gave it (`STAFF_SWITCHES` in staff.ts).
 */
export const PERMISSIONS = [
  'session.own', // anyone logged in: their own session (lock, log out)
  'settings.view',
  'settings.manage',
  // P1.5: the Staff page and its routes. Owner only: no staff switch grants it.
  'staff.manage',
  // P1.7: list and look items up; change them; see and change the purchase price (`01` #1).
  'items.view',
  'items.manage',
  'items.view_cost',
  // P1.8: see stock and its history; opening stock and adjustments (`01` #11).
  'stock.view',
  'stock.adjust',
  // P2.1: suppliers and purchase entries; cancelling one (`04` #14, #15). Off unless the owner turns them on.
  'purchases.enter',
  'purchases.cancel',
  // P1.13: the billing page, its catalogue copy and held bills (`02`).
  'billing.sell',
  // P1.13: discounts up to the person's limit (`02` #12); the owner sets each staff login's limit.
  'billing.discount',
  // P1.18: sell on credit, to a customer with a name and phone (`03` #10). Off unless the owner turns it on.
  'billing.udhaar',
  // P1.16: cancel a bill on its own day (`02` #13, #35). Off unless the owner turns it on.
  'billing.cancel',
  // P1.16: take goods back on a credit note (`02` #37), apart from cancelling. Off unless the owner turns it on.
  'billing.return',
  // P1.13: find customers at the counter; add and edit them (`02` #2, #7).
  'customers.view',
  'customers.manage',
  // P2.3: mark the branch's attendance; see other people's attendance (`05` #25, #26).
  'attendance.mark',
  'attendance.view_all',
  // P2.4: see other people's salaries and slips; set them; give advances; finalize and pay
  // (`05` #25, #26). Off unless the owner turns them on.
  'salary.view',
  'salary.set',
  'salary.advance',
  'salary.pay',
  // P2.10: the branch's sales, its profit and what customers owe, on a staff login's home page
  // (`08` #10). Off unless the owner turns them on.
  'dashboard.sales',
  'dashboard.profit',
  'dashboard.udhaar',
  // P3.3: ask the assistant (`09` #10). It sees only what the person may see. Off unless the owner
  // turns it on.
  'assistant.use',
] as const;
export type Permission = (typeof PERMISSIONS)[number];
