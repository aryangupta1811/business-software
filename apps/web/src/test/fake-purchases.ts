import type {
  ItemsContext,
  ItemView,
  PurchaseListItem,
  PurchaseView,
  SupplierView,
} from '@business-software/shared';
import { BRANCH_ID } from './fake-staff';

// Made-up ids, names and numbers; the GSTIN is the repo's own made-up one.
export const GUPTA: SupplierView = {
  id: '00000000-0000-4000-8000-0000000000d1',
  name: 'Gupta Traders',
  phone: '9876500011',
  gstin: '27ABCDE1234F1Z0',
  stateCode: '27',
  creditDays: 30,
  archived: false,
  version: 1,
};

/** No GSTIN, so their bills carry no GST. */
export const MANDI: SupplierView = {
  ...GUPTA,
  id: '00000000-0000-4000-8000-0000000000d2',
  name: 'Mandi Vegetables',
  phone: null,
  gstin: null,
  creditDays: 7,
};

export const BOX_ID = '00000000-0000-4000-8000-0000000000b9';

/** Sold by the piece, bought by the box of 24. */
export const BISCUIT: ItemView = {
  id: '00000000-0000-4000-8000-0000000000e1',
  kind: 'goods',
  name: 'Glucose Biscuit 80 g',
  hindiName: null,
  code: 'BISC',
  categoryId: null,
  brand: null,
  stockUnit: 'piece',
  sellingPrice: 1_000,
  wholesalePrice: null,
  purchasePrice: 700,
  mrp: 1_000,
  priceIncludesTax: true,
  gstRate: 1_800,
  hsn: '1905',
  archived: false,
  version: 4,
  packs: [
    {
      id: BOX_ID,
      unitCode: 'box',
      unitId: null,
      unitName: null,
      size: 24_000,
      sellingPrice: null,
      mrp: null,
      soldAsPack: false,
      boughtAsPack: true,
    },
  ],
  barcodes: [],
  levels: [],
};

/** No packs: a search result goes straight to its quantity. */
export const SOAP: ItemView = {
  ...BISCUIT,
  id: '00000000-0000-4000-8000-0000000000e2',
  name: 'Neem Soap',
  code: 'SOAP',
  sellingPrice: 15_000,
  mrp: 16_000,
  version: 2,
  packs: [],
};

export const DELIVERY: ItemView = {
  ...SOAP,
  id: '00000000-0000-4000-8000-0000000000e3',
  kind: 'service',
  name: 'Home delivery',
  code: 'DELV',
  mrp: null,
};

export const ITEMS_CONTEXT: ItemsContext = {
  canViewCost: true,
  canManage: true,
  canViewStock: true,
  canAdjustStock: true,
  branchId: BRANCH_ID,
  branchStateCode: '27',
  needsGst: true,
  features: ['multiple_units'],
  branches: [{ id: BRANCH_ID, name: 'Main shop' }],
};

export const PURCHASE_ID = '00000000-0000-4000-8000-0000000000f1';

/** 10 + 1 free at ₹110 before 18% GST, ₹50 freight, ₹500 paid now. */
export const PURCHASE: PurchaseView = {
  id: PURCHASE_ID,
  supplierId: GUPTA.id,
  supplierName: GUPTA.name,
  supplierGstin: GUPTA.gstin,
  supplierStateCode: '27',
  billNumber: '1182',
  billDate: '2026-12-24',
  businessDate: '2026-12-25',
  branchId: BRANCH_ID,
  branchCode: 'HO',
  billTotalPaise: 135_700,
  unpaidPaise: 85_700,
  dueDate: '2027-01-23',
  cancelled: false,
  tax: 'cgst-sgst',
  pricesIncludeTax: false,
  createdAt: '2026-12-25T06:30:00.000Z',
  enteredBy: 'Ravi Sharma',
  taxablePaise: 115_000,
  cgstPaise: 10_350,
  sgstPaise: 10_350,
  igstPaise: 0,
  lines: [
    {
      lineNo: 1,
      itemId: SOAP.id,
      itemName: SOAP.name,
      itemHindiName: null,
      unit: 'piece',
      hsn: '1905',
      quantityThousandths: 10_000,
      freeThousandths: 1_000,
      unitCostPaise: 11_000,
      discountPaise: 0,
      rateBasisPoints: 1_800,
      costPerStockUnitPaise: 10_000,
      taxablePaise: 110_000,
      cgstPaise: 9_900,
      sgstPaise: 9_900,
      igstPaise: 0,
      totalPaise: 129_800,
    },
  ],
  otherCharges: {
    rateBasisPoints: 1_800,
    taxablePaise: 5_000,
    cgstPaise: 450,
    sgstPaise: 450,
    igstPaise: 0,
    totalPaise: 5_900,
  },
  roundOffPaise: 0,
  payments: [{ mode: 'cash', amountPaise: 50_000, reference: null }],
  cancellation: null,
  cancelBlock: null,
};

export function listItem(extra: Partial<PurchaseListItem> = {}): PurchaseListItem {
  return {
    id: PURCHASE_ID,
    supplierName: GUPTA.name,
    billNumber: '1182',
    billDate: '2026-12-24',
    businessDate: '2026-12-25',
    branchId: BRANCH_ID,
    branchCode: 'HO',
    billTotalPaise: 135_700,
    unpaidPaise: 85_700,
    dueDate: '2027-01-23',
    cancelled: false,
    ...extra,
  };
}
