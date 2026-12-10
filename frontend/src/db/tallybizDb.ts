import Dexie, { type Table } from 'dexie';
import type {
  Customer,
  Supplier,
  Item,
  SalesInvoice,
  PurchaseInvoice,
  PaymentEntry,
  GLEntryRow,
  StockLedgerRow,
  FinancialStatements,
} from '../types/erp';
import type { DashboardSummary } from '../utils/erpHelpers';

export interface CachedRecord<T> {
  key: string; // `${companyId}:${id}`
  companyId: number;
  data: T;
  updatedAt: number;
}

export interface CompanySnapshot {
  companyId: number;
  finance?: FinancialStatements | null;
  gstData?: any[] | null;
  dashboardSummary?: DashboardSummary | null;
  partyOutstanding?: any | null;
  lastSyncedAt: number;
}

export interface OfflineVoucher {
  id?: number;
  localRef: string;
  companyId: number;
  unitId?: string;
  voucherType: 'SALES_INVOICE' | 'PURCHASE_INVOICE' | 'PAYMENT' | 'JOURNAL' | 'UNIT_EXPENSE';
  endpoint: string;
  method: 'POST' | 'PUT';
  payload: any;
  status: 'PENDING' | 'SYNCING' | 'FAILED';
  errorMessage?: string;
  createdAt: number;
}

export interface CachedAuthUser {
  usernameKey: string; // lowercase username or email
  passwordHash: string;
  token: string;
  user: any;
  savedAt: number;
}

export interface CachedCompanyItem {
  id: string;
  data: any;
  updatedAt: number;
}

class TallyBizDatabase extends Dexie {
  customers!: Table<CachedRecord<Customer>, string>;
  suppliers!: Table<CachedRecord<Supplier>, string>;
  items!: Table<CachedRecord<Item>, string>;
  salesInvoices!: Table<CachedRecord<SalesInvoice>, string>;
  purchaseInvoices!: Table<CachedRecord<PurchaseInvoice>, string>;
  payments!: Table<CachedRecord<PaymentEntry>, string>;
  glEntries!: Table<CachedRecord<GLEntryRow>, string>;
  stockLedger!: Table<CachedRecord<StockLedgerRow>, string>;
  snapshots!: Table<CompanySnapshot, number>;
  offlineVouchers!: Table<OfflineVoucher, number>;
  authCache!: Table<CachedAuthUser, string>;
  companiesCache!: Table<CachedCompanyItem, string>;

  constructor() {
    super('TallyBIZ_ERP_DB');
    this.version(1).stores({
      customers: 'key, companyId',
      suppliers: 'key, companyId',
      items: 'key, companyId',
      salesInvoices: 'key, companyId',
      purchaseInvoices: 'key, companyId',
      payments: 'key, companyId',
      glEntries: 'key, companyId',
      stockLedger: 'key, companyId',
      snapshots: 'companyId',
      offlineVouchers: '++id, companyId, status, createdAt',
    });
    this.version(2).stores({
      customers: 'key, companyId',
      suppliers: 'key, companyId',
      items: 'key, companyId',
      salesInvoices: 'key, companyId',
      purchaseInvoices: 'key, companyId',
      payments: 'key, companyId',
      glEntries: 'key, companyId',
      stockLedger: 'key, companyId',
      snapshots: 'companyId',
      offlineVouchers: '++id, companyId, status, createdAt',
      authCache: 'usernameKey',
      companiesCache: 'id',
    });
  }
}

export const tallybizDb = new TallyBizDatabase();

async function hashSecret(raw: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {}
  return btoa(unescape(encodeURIComponent(raw)));
}

export async function saveOfflineCredentials(
  loginInput: string,
  password: string,
  token: string,
  user: any
): Promise<void> {
  try {
    const passwordHash = await hashSecret(password);
    const keys = new Set<string>();
    if (loginInput.trim()) keys.add(loginInput.trim().toLowerCase());
    if (user?.username) keys.add(String(user.username).trim().toLowerCase());
    if (user?.email) keys.add(String(user.email).trim().toLowerCase());

    const records: CachedAuthUser[] = Array.from(keys).map((k) => ({
      usernameKey: k,
      passwordHash,
      token: token || 'offline.local.jwt',
      user,
      savedAt: Date.now(),
    }));
    await tallybizDb.authCache.bulkPut(records);
  } catch (err) {
    console.warn('Failed to cache offline credentials:', err);
  }
}

export async function verifyOfflineCredentials(
  loginInput: string,
  password: string
): Promise<{ token: string; user: any } | null> {
  try {
    const key = loginInput.trim().toLowerCase();
    if (!key || !password) return null;
    const found = await tallybizDb.authCache.get(key);
    if (!found) return null;
    const candidateHash = await hashSecret(password);
    if (candidateHash !== found.passwordHash) return null;
    return { token: found.token, user: found.user };
  } catch {
    return null;
  }
}

export async function saveCachedCompanies(list: any[]): Promise<void> {
  if (!Array.isArray(list) || list.length === 0) return;
  try {
    const now = Date.now();
    await tallybizDb.companiesCache.clear();
    await tallybizDb.companiesCache.bulkPut(
      list.map((c) => ({
        id: String(c.id),
        data: c,
        updatedAt: now,
      }))
    );
  } catch {}
}

export async function loadCachedCompanies(): Promise<any[]> {
  try {
    const rows = await tallybizDb.companiesCache.toArray();
    return rows.map((r) => r.data);
  } catch {
    return [];
  }
}

function wrapRecords<T extends { id?: number }>(companyId: number, rows: T[]): CachedRecord<T>[] {
  const now = Date.now();
  return rows.map((row, idx) => ({
    key: `${companyId}:${row.id ?? `tmp_${idx}`}`,
    companyId,
    data: row,
    updatedAt: now,
  }));
}

export interface MasterCachePayload {
  customers?: Customer[] | null;
  suppliers?: Supplier[] | null;
  items?: Item[] | null;
  salesInvoices?: SalesInvoice[] | null;
  purchaseInvoices?: PurchaseInvoice[] | null;
  payments?: PaymentEntry[] | null;
  glEntries?: GLEntryRow[] | null;
  stockLedger?: StockLedgerRow[] | null;
  finance?: FinancialStatements | null;
  gstData?: any[] | null;
  dashboardSummary?: DashboardSummary | null;
  partyOutstanding?: any | null;
}

export async function saveMasterCache(companyId: number, payload: MasterCachePayload): Promise<void> {
  if (!companyId) return;
  try {
    await tallybizDb.transaction(
      'rw',
      [
        tallybizDb.customers,
        tallybizDb.suppliers,
        tallybizDb.items,
        tallybizDb.salesInvoices,
        tallybizDb.purchaseInvoices,
        tallybizDb.payments,
        tallybizDb.glEntries,
        tallybizDb.stockLedger,
        tallybizDb.snapshots,
      ],
      async () => {
        if (payload.customers) {
          await tallybizDb.customers.where('companyId').equals(companyId).delete();
          await tallybizDb.customers.bulkPut(wrapRecords(companyId, payload.customers));
        }
        if (payload.suppliers) {
          await tallybizDb.suppliers.where('companyId').equals(companyId).delete();
          await tallybizDb.suppliers.bulkPut(wrapRecords(companyId, payload.suppliers));
        }
        if (payload.items) {
          await tallybizDb.items.where('companyId').equals(companyId).delete();
          await tallybizDb.items.bulkPut(wrapRecords(companyId, payload.items));
        }
        if (payload.salesInvoices) {
          await tallybizDb.salesInvoices.where('companyId').equals(companyId).delete();
          await tallybizDb.salesInvoices.bulkPut(wrapRecords(companyId, payload.salesInvoices));
        }
        if (payload.purchaseInvoices) {
          await tallybizDb.purchaseInvoices.where('companyId').equals(companyId).delete();
          await tallybizDb.purchaseInvoices.bulkPut(wrapRecords(companyId, payload.purchaseInvoices));
        }
        if (payload.payments) {
          await tallybizDb.payments.where('companyId').equals(companyId).delete();
          await tallybizDb.payments.bulkPut(wrapRecords(companyId, payload.payments));
        }
        if (payload.glEntries) {
          await tallybizDb.glEntries.where('companyId').equals(companyId).delete();
          await tallybizDb.glEntries.bulkPut(wrapRecords(companyId, payload.glEntries));
        }
        if (payload.stockLedger) {
          await tallybizDb.stockLedger.where('companyId').equals(companyId).delete();
          await tallybizDb.stockLedger.bulkPut(wrapRecords(companyId, payload.stockLedger));
        }

        const existing = await tallybizDb.snapshots.get(companyId);
        await tallybizDb.snapshots.put({
          companyId,
          finance: payload.finance !== undefined ? payload.finance : existing?.finance,
          gstData: payload.gstData !== undefined ? payload.gstData : existing?.gstData,
          dashboardSummary:
            payload.dashboardSummary !== undefined ? payload.dashboardSummary : existing?.dashboardSummary,
          partyOutstanding:
            payload.partyOutstanding !== undefined ? payload.partyOutstanding : existing?.partyOutstanding,
          lastSyncedAt: Date.now(),
        });
      }
    );
  } catch (err) {
    console.warn('IndexedDB cache write skipped:', err);
  }
}

export async function loadMasterCache(companyId: number): Promise<(MasterCachePayload & { lastSyncedAt?: number }) | null> {
  if (!companyId) return null;
  try {
    const [
      customers,
      suppliers,
      items,
      salesInvoices,
      purchaseInvoices,
      payments,
      glEntries,
      stockLedger,
      snapshot,
    ] = await Promise.all([
      tallybizDb.customers.where('companyId').equals(companyId).toArray(),
      tallybizDb.suppliers.where('companyId').equals(companyId).toArray(),
      tallybizDb.items.where('companyId').equals(companyId).toArray(),
      tallybizDb.salesInvoices.where('companyId').equals(companyId).toArray(),
      tallybizDb.purchaseInvoices.where('companyId').equals(companyId).toArray(),
      tallybizDb.payments.where('companyId').equals(companyId).toArray(),
      tallybizDb.glEntries.where('companyId').equals(companyId).toArray(),
      tallybizDb.stockLedger.where('companyId').equals(companyId).toArray(),
      tallybizDb.snapshots.get(companyId),
    ]);

    const hasAnyData =
      customers.length > 0 ||
      suppliers.length > 0 ||
      items.length > 0 ||
      salesInvoices.length > 0 ||
      purchaseInvoices.length > 0 ||
      payments.length > 0 ||
      Boolean(snapshot);

    if (!hasAnyData) return null;

    return {
      customers: customers.map((r) => r.data),
      suppliers: suppliers.map((r) => r.data),
      items: items.map((r) => r.data),
      salesInvoices: salesInvoices.map((r) => r.data),
      purchaseInvoices: purchaseInvoices.map((r) => r.data),
      payments: payments.map((r) => r.data),
      glEntries: glEntries.map((r) => r.data),
      stockLedger: stockLedger.map((r) => r.data),
      finance: snapshot?.finance ?? null,
      gstData: snapshot?.gstData ?? null,
      dashboardSummary: snapshot?.dashboardSummary ?? null,
      partyOutstanding: snapshot?.partyOutstanding ?? null,
      lastSyncedAt: snapshot?.lastSyncedAt,
    };
  } catch (err) {
    console.warn('IndexedDB cache read failed:', err);
    return null;
  }
}
