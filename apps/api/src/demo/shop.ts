// The demo shop's fixed facts (ADR 0016): a fictional kirana store in Pune, its items with GST
// rates and packs, its customers and its staff. Everything here is made up. Brands are invented,
// names are common first and last names with no one in mind, and every phone number starts with
// a 1, which no Indian mobile number does, so a WhatsApp link built from one opens no real chat
// (ADR 0016's 2026-11-24 note). Rates and HSN codes are plausible, not tax advice.
import { FESTIVAL_DATES, type BuiltInUnit, type Festival } from '@business-software/shared';

export const SHOP = {
  name: 'Demo Kirana Store',
  ownerName: 'Demo Owner',
  /** Starts with 1: not a mobile number. */
  phone: '1000000000',
  stateCode: '27',
  address: '12 Market Road, Shivaji Nagar, Pune',
  pinCode: '411005',
  /** The well-known placeholder PAN pattern, with a valid check character. */
  gstin: '27ABCDE1234F1Z0',
} as const;

export const CATEGORIES = [
  'Grains and flour',
  'Dals',
  'Oils and ghee',
  'Snacks and biscuits',
  'Drinks',
  'Personal care',
  'Household',
  'Dairy and eggs',
  'Spices',
] as const;
export type Category = (typeof CATEGORIES)[number];

export interface DemoPack {
  unit: BuiltInUnit;
  /** Thousandths of the item's stock unit in one pack. */
  size: number;
}

export interface DemoItem {
  name: string;
  hindiName: string;
  category: Category;
  unit: BuiltInUnit;
  /** Paise per stock unit, GST included. */
  price: number;
  mrp: number | null;
  /** Paise per stock unit. */
  cost: number;
  /** Basis points. */
  gst: 0 | 500 | 1800 | 4000;
  hsn: string;
  /** Stock on the first day of a 42-day history, thousandths of the stock unit (scaled for other lengths). */
  opening: number;
  /** Low-stock level, thousandths of the stock unit. */
  low: number;
  /** How often it is bought, relative to the others. */
  popularity: number;
  /** Sold by weight or volume: bills carry quantities like 0.750 kg. */
  loose: boolean;
  pack?: DemoPack;
}

const kg = (n: number) => n * 1000;

/** Item `code` fields and barcodes are made from the position in this list: DM001, DM002... */
export const ITEMS: readonly DemoItem[] = [
  {
    name: 'Basmati Rice (loose)',
    hindiName: 'बासमती चावल',
    category: 'Grains and flour',
    unit: 'kg',
    price: 12000,
    mrp: null,
    cost: 9800,
    gst: 0,
    hsn: '1006',
    opening: 563000,
    low: kg(60),
    popularity: 9,
    loose: true,
    pack: { unit: 'bag', size: kg(25) },
  },
  {
    name: 'Sona Masoori Rice (loose)',
    hindiName: 'सोना मसूरी चावल',
    category: 'Grains and flour',
    unit: 'kg',
    price: 6200,
    mrp: null,
    cost: 5200,
    gst: 0,
    hsn: '1006',
    opening: 720000,
    low: kg(80),
    popularity: 10,
    loose: true,
    pack: { unit: 'bag', size: kg(25) },
  },
  {
    name: 'Wheat Atta (loose)',
    hindiName: 'गेहूं का आटा',
    category: 'Grains and flour',
    unit: 'kg',
    price: 3800,
    mrp: null,
    cost: 3100,
    gst: 0,
    hsn: '1101',
    opening: 470000,
    low: kg(100),
    popularity: 12,
    loose: true,
    pack: { unit: 'bag', size: kg(10) },
  },
  {
    name: 'Sunrise Atta 5 kg',
    hindiName: 'सनराइज आटा 5 किलो',
    category: 'Grains and flour',
    unit: 'piece',
    price: 24500,
    mrp: 26000,
    cost: 20800,
    gst: 500,
    hsn: '1101',
    opening: 195000,
    low: kg(10),
    popularity: 5,
    loose: false,
  },
  {
    name: 'Toor Dal',
    hindiName: 'तूर दाल',
    category: 'Dals',
    unit: 'kg',
    price: 15000,
    mrp: null,
    cost: 12800,
    gst: 0,
    hsn: '0713',
    opening: 350000,
    low: kg(25),
    popularity: 8,
    loose: true,
  },
  {
    name: 'Moong Dal',
    hindiName: 'मूंग दाल',
    category: 'Dals',
    unit: 'kg',
    price: 13000,
    mrp: null,
    cost: 11000,
    gst: 0,
    hsn: '0713',
    opening: 245000,
    low: kg(20),
    popularity: 6,
    loose: true,
  },
  {
    name: 'Chana Dal',
    hindiName: 'चना दाल',
    category: 'Dals',
    unit: 'kg',
    price: 9500,
    mrp: null,
    cost: 8000,
    gst: 0,
    hsn: '0713',
    opening: 165000,
    low: kg(20),
    popularity: 6,
    loose: true,
  },
  {
    name: 'Sugar',
    hindiName: 'चीनी',
    category: 'Grains and flour',
    unit: 'kg',
    price: 4600,
    mrp: null,
    cost: 4100,
    gst: 500,
    hsn: '1701',
    opening: 750000,
    low: kg(50),
    popularity: 11,
    loose: true,
    pack: { unit: 'bag', size: kg(50) },
  },
  {
    name: 'Iodised Salt 1 kg',
    hindiName: 'आयोडीन नमक 1 किलो',
    category: 'Spices',
    unit: 'piece',
    price: 2400,
    mrp: 2800,
    cost: 1800,
    gst: 0,
    hsn: '2501',
    opening: 330000,
    low: 40_000,
    popularity: 7,
    loose: false,
  },
  {
    name: 'Chai Patti 250 g',
    hindiName: 'चाय पत्ती 250 ग्राम',
    category: 'Drinks',
    unit: 'piece',
    price: 11000,
    mrp: 12000,
    cost: 8800,
    gst: 500,
    hsn: '0902',
    opening: 500000,
    low: 30_000,
    popularity: 9,
    loose: false,
    pack: { unit: 'box', size: 10_000 },
  },
  {
    name: 'Golden Sun Sunflower Oil 1 L',
    hindiName: 'गोल्डन सन सूरजमुखी तेल 1 लीटर',
    category: 'Oils and ghee',
    unit: 'piece',
    price: 16500,
    mrp: 18000,
    cost: 14800,
    gst: 500,
    hsn: '1512',
    opening: 550000,
    low: 30_000,
    popularity: 8,
    loose: false,
    pack: { unit: 'box', size: 12_000 },
  },
  {
    name: 'Kachi Ghani Mustard Oil 1 L',
    hindiName: 'कच्ची घानी सरसों तेल 1 लीटर',
    category: 'Oils and ghee',
    unit: 'piece',
    price: 17500,
    mrp: 19000,
    cost: 15600,
    gst: 500,
    hsn: '1514',
    opening: 250000,
    low: 20_000,
    popularity: 5,
    loose: false,
  },
  {
    name: 'Pure Ghee 500 ml',
    hindiName: 'शुद्ध घी 500 मिली',
    category: 'Oils and ghee',
    unit: 'piece',
    price: 32000,
    mrp: 34000,
    cost: 28500,
    gst: 500,
    hsn: '0405',
    opening: 118000,
    low: 15_000,
    popularity: 3,
    loose: false,
  },
  {
    name: 'Crunchy Glucose Biscuits 100 g',
    hindiName: 'क्रंची ग्लूकोज बिस्कुट 100 ग्राम',
    category: 'Snacks and biscuits',
    unit: 'piece',
    price: 1000,
    mrp: 1000,
    cost: 800,
    gst: 500,
    hsn: '1905',
    opening: 1500000,
    low: 100_000,
    popularity: 14,
    loose: false,
    pack: { unit: 'box', size: 48_000 },
  },
  {
    name: 'Masala Munch Namkeen 150 g',
    hindiName: 'मसाला मंच नमकीन 150 ग्राम',
    category: 'Snacks and biscuits',
    unit: 'piece',
    price: 3000,
    mrp: 3000,
    cost: 2400,
    gst: 500,
    hsn: '2106',
    opening: 300000,
    low: 40_000,
    popularity: 8,
    loose: false,
  },
  {
    name: 'Quick Noodles 70 g',
    hindiName: 'क्विक नूडल्स 70 ग्राम',
    category: 'Snacks and biscuits',
    unit: 'piece',
    price: 1400,
    mrp: 1400,
    cost: 1100,
    gst: 500,
    hsn: '1902',
    opening: 630000,
    low: 60_000,
    popularity: 10,
    loose: false,
    pack: { unit: 'box', size: 24_000 },
  },
  {
    name: 'Fizzo Cola 600 ml',
    hindiName: 'फ़िज़ो कोला 600 मिली',
    category: 'Drinks',
    unit: 'piece',
    price: 4000,
    mrp: 4000,
    cost: 3300,
    gst: 4000,
    hsn: '2202',
    opening: 560000,
    low: 48_000,
    popularity: 9,
    loose: false,
    pack: { unit: 'box', size: 12_000 },
  },
  {
    name: 'Packaged Water 1 L',
    hindiName: 'पैकेज्ड पानी 1 लीटर',
    category: 'Drinks',
    unit: 'piece',
    price: 2000,
    mrp: 2000,
    cost: 1400,
    gst: 1800,
    hsn: '2201',
    opening: 390000,
    low: 48_000,
    popularity: 7,
    loose: false,
    pack: { unit: 'box', size: 12_000 },
  },
  {
    name: 'Fresh Lime Bath Soap 100 g',
    hindiName: 'फ्रेश लाइम साबुन 100 ग्राम',
    category: 'Personal care',
    unit: 'piece',
    price: 3800,
    mrp: 4000,
    cost: 3100,
    gst: 500,
    hsn: '3401',
    opening: 330000,
    low: 30_000,
    popularity: 7,
    loose: false,
  },
  {
    name: 'Bright Smile Toothpaste 100 g',
    hindiName: 'ब्राइट स्माइल टूथपेस्ट 100 ग्राम',
    category: 'Personal care',
    unit: 'piece',
    price: 6500,
    mrp: 7000,
    cost: 5200,
    gst: 500,
    hsn: '3306',
    opening: 260000,
    low: 24_000,
    popularity: 5,
    loose: false,
  },
  {
    name: 'Silky Shampoo Sachet',
    hindiName: 'सिल्की शैम्पू सैशे',
    category: 'Personal care',
    unit: 'piece',
    price: 300,
    mrp: 300,
    cost: 220,
    gst: 1800,
    hsn: '3305',
    opening: 1750000,
    low: 100_000,
    popularity: 6,
    loose: false,
    pack: { unit: 'box', size: 100_000 },
  },
  {
    name: 'Washwell Detergent Powder 1 kg',
    hindiName: 'वॉशवेल डिटर्जेंट पाउडर 1 किलो',
    category: 'Household',
    unit: 'piece',
    price: 12000,
    mrp: 13000,
    cost: 9800,
    gst: 1800,
    hsn: '3402',
    opening: 190000,
    low: 20_000,
    popularity: 4,
    loose: false,
  },
  {
    name: 'Safety Matches',
    hindiName: 'माचिस',
    category: 'Household',
    unit: 'piece',
    price: 200,
    mrp: 200,
    cost: 140,
    gst: 500,
    hsn: '3605',
    opening: 300000,
    low: 60_000,
    popularity: 6,
    loose: false,
    pack: { unit: 'pack', size: 10_000 },
  },
  {
    name: 'Agarbatti Pack',
    hindiName: 'अगरबत्ती पैक',
    category: 'Household',
    unit: 'piece',
    price: 2000,
    mrp: 2000,
    cost: 1500,
    gst: 500,
    hsn: '3307',
    opening: 185000,
    low: 30_000,
    popularity: 4,
    loose: false,
  },
  {
    name: 'Toned Milk 500 ml',
    hindiName: 'टोंड दूध 500 मिली',
    category: 'Dairy and eggs',
    unit: 'piece',
    price: 2900,
    mrp: 2900,
    cost: 2700,
    gst: 0,
    hsn: '0401',
    opening: 590000,
    low: 40_000,
    popularity: 13,
    loose: false,
  },
  {
    name: 'Paneer 200 g',
    hindiName: 'पनीर 200 ग्राम',
    category: 'Dairy and eggs',
    unit: 'piece',
    price: 9000,
    mrp: 9500,
    cost: 7800,
    gst: 0,
    hsn: '0406',
    opening: 128000,
    low: 12_000,
    popularity: 4,
    loose: false,
  },
  {
    name: 'Bread Loaf',
    hindiName: 'ब्रेड',
    category: 'Dairy and eggs',
    unit: 'piece',
    price: 3500,
    mrp: 4000,
    cost: 2900,
    gst: 0,
    hsn: '1905',
    opening: 340000,
    low: 20_000,
    popularity: 8,
    loose: false,
  },
  {
    name: 'Eggs',
    hindiName: 'अंडे',
    category: 'Dairy and eggs',
    unit: 'piece',
    price: 700,
    mrp: null,
    cost: 550,
    gst: 0,
    hsn: '0407',
    opening: 520000,
    low: 120_000,
    popularity: 9,
    loose: false,
    pack: { unit: 'dozen', size: 12_000 },
  },
  {
    name: 'Turmeric Powder 100 g',
    hindiName: 'हल्दी पाउडर 100 ग्राम',
    category: 'Spices',
    unit: 'piece',
    price: 3500,
    mrp: 3800,
    cost: 2800,
    gst: 500,
    hsn: '0910',
    opening: 175000,
    low: 15_000,
    popularity: 4,
    loose: false,
  },
  {
    name: 'Red Chilli Powder 100 g',
    hindiName: 'लाल मिर्च पाउडर 100 ग्राम',
    category: 'Spices',
    unit: 'piece',
    price: 4800,
    mrp: 5200,
    cost: 3900,
    gst: 500,
    hsn: '0904',
    opening: 180000,
    low: 15_000,
    popularity: 4,
    loose: false,
  },
  {
    name: 'Garam Masala 50 g',
    hindiName: 'गरम मसाला 50 ग्राम',
    category: 'Spices',
    unit: 'piece',
    price: 4200,
    mrp: 4500,
    cost: 3400,
    gst: 500,
    hsn: '0910',
    opening: 114000,
    low: 12_000,
    popularity: 3,
    loose: false,
  },
];

/** A service on the bill: no stock, a SAC code. */
export const SERVICE = {
  name: 'Home delivery',
  hindiName: 'घर पहुँच सेवा',
  price: 2000,
  gst: 1800,
  sac: '996812',
} as const;

export interface DemoCustomer {
  name: string;
  /** Starts with 1: not a mobile number. */
  phone: string;
  /** Rupees in paise; null for no limit set. */
  creditLimit: number | null;
  dueDays: number;
  /** How the customer behaves with udhaar. */
  udhaar: 'none' | 'pays_regularly' | 'overdue';
  /** Share of bills that are this customer's, relative to the others. */
  weight: number;
  /** Stopped coming this many days before the history ends. */
  goneForDays?: number;
  /** The old notebook's balance on day one, in paise. */
  opening?: number;
}

export const CUSTOMERS: readonly DemoCustomer[] = [
  {
    name: 'Sunita Deshmukh',
    phone: '1000000101',
    creditLimit: 500_000,
    dueDays: 30,
    udhaar: 'pays_regularly',
    weight: 6,
  },
  {
    name: 'Meera Joshi',
    phone: '1000000102',
    creditLimit: 800_000,
    dueDays: 30,
    udhaar: 'pays_regularly',
    weight: 5,
  },
  {
    name: 'Fatima Sheikh',
    phone: '1000000103',
    creditLimit: 600_000,
    dueDays: 30,
    udhaar: 'pays_regularly',
    weight: 5,
  },
  {
    name: 'Raju Pawar',
    phone: '1000000104',
    creditLimit: 300_000,
    dueDays: 15,
    udhaar: 'pays_regularly',
    weight: 4,
  },
  {
    name: 'Kailas Jadhav',
    phone: '1000000105',
    creditLimit: 1_000_000,
    dueDays: 20,
    udhaar: 'overdue',
    weight: 4,
    opening: 125_000,
  },
  {
    name: 'Anil Shinde',
    phone: '1000000106',
    creditLimit: 200_000,
    dueDays: 7,
    udhaar: 'overdue',
    weight: 3,
  },
  {
    name: 'Pooja Kulkarni',
    phone: '1000000107',
    creditLimit: null,
    dueDays: 30,
    udhaar: 'none',
    weight: 5,
  },
  {
    name: 'Vikram More',
    phone: '1000000108',
    creditLimit: null,
    dueDays: 30,
    udhaar: 'none',
    weight: 4,
  },
  {
    name: 'Neha Patil',
    phone: '1000000109',
    creditLimit: null,
    dueDays: 30,
    udhaar: 'none',
    weight: 4,
  },
  {
    name: 'Imran Qureshi',
    phone: '1000000110',
    creditLimit: null,
    dueDays: 30,
    udhaar: 'none',
    weight: 3,
  },
  {
    name: 'Lakshmi Iyer',
    phone: '1000000111',
    creditLimit: null,
    dueDays: 30,
    udhaar: 'none',
    weight: 3,
  },
  {
    name: 'Harpreet Singh',
    phone: '1000000112',
    creditLimit: null,
    dueDays: 30,
    udhaar: 'none',
    weight: 2,
    goneForDays: 38,
  },
];

/** A business customer that gets tax invoices with its GSTIN (made up, with a valid check character). */
export const BUSINESS_CUSTOMER = {
  name: 'Sai Tiffin Centre',
  phone: '1000000120',
  legalName: 'Sai Tiffin Centre',
  address: '4 Station Road, Kasba Peth, Pune',
  pinCode: '411011',
  gstin: '27AAAAA0000A1Z5',
  stateCode: '27',
} as const;

export const STAFF = {
  cashier: { name: 'Demo Cashier', phone: '1000000201', weeklyOffDay: 0, salary: 1_400_000 },
  helper: {
    name: 'Ganesh (shop helper)',
    phone: '1000000202',
    weeklyOffDay: 3,
    salary: 1_100_000,
    /** Paise an hour. */
    overtime: 6_000,
  },
} as const;

export interface DemoSupplier {
  name: string;
  phone: string;
  /** The first 14 characters, on the placeholder PAN pattern; null: a supplier without GST. */
  gstin: string | null;
  stateCode: string;
  creditDays: number;
  categories: readonly Category[];
  /** Off every line, in basis points. */
  discount?: number;
  /** An item that comes with one free in ten. */
  free?: string;
  /** Bill numbers look like the supplier's own: `AT/101`. */
  prefix: string;
  /** What is paid on the day: everything, half, or nothing on every second bill. */
  pays: 'all' | 'half' | 'every_other';
}

/** Together they deliver every category once. */
export const SUPPLIERS: readonly DemoSupplier[] = [
  {
    name: 'Annapurna Grain Traders',
    phone: '1000000301',
    gstin: '27AAAAA0000A1Z',
    stateCode: '27',
    creditDays: 15,
    categories: ['Grains and flour', 'Dals', 'Spices'],
    prefix: 'AT',
    pays: 'every_other',
  },
  {
    // From Gujarat, so its bills carry IGST.
    name: 'Sabarmati Wholesale Agency',
    phone: '1000000302',
    gstin: '24AAAAA0000A1Z',
    stateCode: '24',
    creditDays: 30,
    categories: ['Oils and ghee', 'Snacks and biscuits', 'Drinks', 'Personal care', 'Household'],
    discount: 200,
    free: 'Crunchy Glucose Biscuits 100 g',
    prefix: 'SWA-',
    pays: 'half',
  },
  {
    name: 'Shivneri Dairy',
    phone: '1000000303',
    gstin: null,
    stateCode: '27',
    creditDays: 0,
    categories: ['Dairy and eggs'],
    prefix: 'D',
    pays: 'all',
  },
];

/** Festivals Indian shops are busy before: the `lead` days up to and on the date. */
const PEAKS: Partial<Record<Festival, { lead: number; boost: number }>> = {
  diwali: { lead: 6, boost: 2.1 },
  holi: { lead: 3, boost: 1.5 },
};

export const BUSY_DATES = FESTIVAL_DATES.flatMap(({ festival, date }) => {
  const peak = PEAKS[festival];
  return peak === undefined ? [] : [{ festival, date, ...peak }];
});
