import { useEffect, useMemo, useState, type FC } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Building2,
  Calendar,
  Download,
  FolderOpen,
  Landmark,
  Plus,
  Printer,
  Receipt,
  Search,
  Truck,
  Users,
  Wrench,
} from 'lucide-react';
import type { Customer, GLEntryRow, PaymentEntry, PurchaseInvoice, SalesInvoice, Supplier } from '../../types/erp';
import { API_BASE, exportToCSV } from '../../utils/erpHelpers';
import {
  buildSalaryRequestLedgerRows,
  buildStatementVoucherGroups,
  exactAccountMatch,
  getDivisionStatementRows,
  getStaffLedgerBalance,
  isEmployeeLedgerRow,
  mergeUniqueSalaryLedgerRows,
  normalizePartyKey,
  type StatementBuildResult,
  type StatementVoucherGroup,
} from '../../utils/glHelpers';

export interface LedgerPrintPayload {
  entries: GLEntryRow[];
  groups: StatementVoucherGroup[];
  totals: StatementBuildResult['totals'];
  periodLabel: string;
}

interface AccountsTabProps {
  activeCompanyId?: number;
  businessUnits?: any[];
  glEntries: GLEntryRow[];
  allPartyNames: string[];
  customers?: Customer[];
  suppliers?: Supplier[];
  partyOutstanding?: any;
  bankAccounts?: any[];
  invoices?: SalesInvoice[];
  purchases?: PurchaseInvoice[];
  payments?: PaymentEntry[];
  glAccountFilter: string;
  setGlAccountFilter: (filter: string) => void;
  glPartyFilter: string;
  setGlPartyFilter: (filter: string) => void;
  fromDate: string;
  setFromDate: (date: string) => void;
  toDate: string;
  setToDate: (date: string) => void;
  totalDebit: number;
  totalCredit: number;
  closingBalance: number;
  setShowLedgerPrintModal: (show: boolean) => void;
  onOpenLedgerPrint?: (payload: LedgerPrintPayload) => void;
  onNewJournalEntry: () => void;
  onNavigateToVoucher: (voucherNo: string, voucherType: string, row: GLEntryRow) => void;
}

type FolderKey = 'ALL' | 'DEBTORS' | 'CREDITORS' | 'MISC' | 'STAFF' | 'EXPENSES' | 'BANK_CAPITAL';

interface LedgerRowItem {
  key: string;
  name: string;
  underGroup: string;
  folder: FolderKey;
  badgeColor: string;
  badgeBg: string;
  filterType: 'PARTY' | 'ACCOUNT';
  gstAndInfo: string;
  netBalance: number;
  txCount: number;
}

export const AccountsTab: FC<AccountsTabProps> = ({
  activeCompanyId,
  businessUnits = [],
  glEntries,
  allPartyNames,
  customers = [],
  suppliers = [],
  partyOutstanding,
  bankAccounts = [],
  invoices = [],
  payments = [],
  purchases = [],
  glAccountFilter,
  setGlAccountFilter,
  glPartyFilter,
  setGlPartyFilter,
  fromDate,
  setFromDate,
  toDate,
  setToDate,
  totalDebit,
  totalCredit,
  closingBalance,
  setShowLedgerPrintModal,
  onOpenLedgerPrint,
  onNewJournalEntry,
  onNavigateToVoucher,
}) => {
  const symbol = localStorage.getItem('active_company_symbol') || '₹';
  const [viewStep, setViewStep] = useState<'FOLDERS' | 'LIST' | 'STATEMENT'>(() =>
    glPartyFilter !== 'all' || glAccountFilter !== 'all' ? 'STATEMENT' : 'FOLDERS'
  );
  const [selectedFolder, setSelectedFolder] = useState<'ALL' | 'DEBTORS' | 'CREDITORS' | 'MISC' | 'STAFF' | 'EXPENSES' | 'BANK_CAPITAL'>('ALL');
  const [directorySearch, setDirectorySearch] = useState('');
  const [glSearchText, setGlSearchText] = useState('');
  const [periodPreset, setPeriodPreset] = useState<'ALL' | 'TODAY' | 'DAY' | 'THIS_MONTH' | 'LAST_MONTH' | 'MONTH' | 'THIS_YEAR' | 'YEAR' | 'FY_2026_27' | 'FY_2025_26' | 'FY_2024_25' | 'CUSTOM'>('ALL');
  const [dayPicker, setDayPicker] = useState('');
  const [monthPicker, setMonthPicker] = useState('');
  const [yearPicker, setYearPicker] = useState('');
  const [fyPicker, setFyPicker] = useState('');
  const [expandedVouchers, setExpandedVouchers] = useState<Record<string, boolean>>({});
  const [groupByVoucher, setGroupByVoucher] = useState<boolean>(true);
  const [allGlCache, setAllGlCache] = useState<GLEntryRow[]>(() =>
    glPartyFilter === 'all' && glAccountFilter === 'all' ? glEntries : []
  );
  const [workerMasterNames, setWorkerMasterNames] = useState<string[]>([]);
  const [staffPayrollMap, setStaffPayrollMap] = useState<Record<string, { displayName: string; net: number; count: number; info: string }>>({});
  const [staffGlRows, setStaffGlRows] = useState<GLEntryRow[]>([]);

  // Preserve full consolidated GL snapshot whenever unfiltered glEntries load so Back never loses other ledgers
  useEffect(() => {
    if (glPartyFilter === 'all' && glAccountFilter === 'all' && glEntries.length > 0) {
      setAllGlCache(glEntries);
    }
  }, [glEntries, glPartyFilter, glAccountFilter]);

  // Load worker masters and salary requests for the active company.
  useEffect(() => {
    const token = localStorage.getItem('access_token');
    const compId = String(activeCompanyId || localStorage.getItem('active_company_id') || '');
    if (!token || !compId) {
      setWorkerMasterNames([]);
      setStaffPayrollMap({});
      setStaffGlRows([]);
      return;
    }
    setWorkerMasterNames([]);
    setStaffPayrollMap({});
    setStaffGlRows([]);
    let cancelled = false;
    const hdrs: Record<string, string> = { Authorization: `Bearer ${token}` };
    hdrs['X-Company-Id'] = compId;
    const q = `?company_id=${encodeURIComponent(compId)}`;
    Promise.allSettled([
      fetch(`${API_BASE}/accounts/unit-workers/${q}`, { headers: hdrs }).then((r) => (r.ok ? r.json() : { workers: [] })),
      fetch(`${API_BASE}/accounts/requests/${q}`, { headers: hdrs }).then((r) => {
        if (!r.ok) throw new Error(`Salary request list failed with HTTP ${r.status}.`);
        return r.json();
      }),
    ]).then((results) => {
      if (cancelled) return;
      const names = new Set<string>();
      const workersRes = results[0];
      if (workersRes?.status === 'fulfilled') {
        const arr = Array.isArray(workersRes.value)
          ? workersRes.value
          : Array.isArray(workersRes.value?.workers)
            ? workersRes.value.workers
            : Array.isArray(workersRes.value?.results)
              ? workersRes.value.results
              : [];
        for (const w of arr) {
          const n = String(w.name || w.worker_name || w.employee_name || w.full_name || '').replace(/[\s\u00A0]+/g, ' ').trim();
          if (n) names.add(n);
        }
      }
      setWorkerMasterNames(Array.from(names));

      const requestResult = results[1];
      const requests = requestResult?.status === 'fulfilled'
        ? Array.isArray(requestResult.value)
          ? requestResult.value
          : Array.isArray(requestResult.value?.results)
            ? requestResult.value.results
            : []
        : [];
      const salaryRows = buildSalaryRequestLedgerRows(requests);
      const payrollMap: Record<string, { displayName: string; net: number; count: number; info: string }> = {};
      for (const row of salaryRows) {
        const cleanDisplay = String(row.party || '').replace(/[\s\u00A0]+/g, ' ').trim();
        const key = normalizePartyKey(cleanDisplay);
        if (!key) continue;
        const current = payrollMap[key] || { displayName: cleanDisplay, net: 0, count: 0, info: 'Employee Payroll & Advances' };
        current.net -= Number(row.credit || 0);
        current.count += 1;
        payrollMap[key] = current;
      }
      setStaffPayrollMap(payrollMap);
      setStaffGlRows(salaryRows);
    });
    return () => {
      cancelled = true;
    };
  }, [activeCompanyId]);

  const directoryGl = allGlCache.length > 0 ? allGlCache : glEntries;
  const directoryEntries = useMemo(
    () => mergeUniqueSalaryLedgerRows(directoryGl, staffGlRows),
    [directoryGl, staffGlRows],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (viewStep === 'STATEMENT') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setGlPartyFilter('all');
        setGlAccountFilter('all');
        setViewStep('LIST');
      } else if (viewStep === 'LIST') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setGlPartyFilter('all');
        setGlAccountFilter('all');
        setViewStep('FOLDERS');
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [viewStep, setGlAccountFilter, setGlPartyFilter]);

  useEffect(() => {
    document.body.setAttribute('data-gl-subpage', viewStep !== 'FOLDERS' ? 'true' : 'false');
    return () => {
      document.body.removeAttribute('data-gl-subpage');
    };
  }, [viewStep]);

  const formatINR = (num: number) =>
    Math.abs(num).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const nonHoDivisionKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const u of businessUnits || []) {
      if (String(u?.unit_type || '').toUpperCase() === 'HO') continue;
      const k = normalizePartyKey(u?.name);
      if (k) keys.add(k);
    }
    return keys;
  }, [businessUnits]);

  const isDivisionLedgerName = (name: string): boolean => {
    const lower = normalizePartyKey(name);
    if (!lower || lower === 'head office' || lower === 'ho') return false;
    if (nonHoDivisionKeys.size > 0) return nonHoDivisionKeys.has(lower);
    return lower.includes('division') || lower.includes('branch') || lower.includes('unit');
  };

  const formatGlRemarksAndUnit = (row: GLEntryRow) => {
    const rem = String(row.remarks || row.account || '');
    const unitLabel = String(
      (row as any).division_name || (row as any).business_unit_name || (row as any).unit_name || ''
    ).trim();
    return { cleanRemarks: rem, unitLabel };
  };

  const masterLedgers = useMemo<LedgerRowItem[]>(() => {
    const items: LedgerRowItem[] = [];
    const seen = new Set<string>();

    const custBalMap = new Map<string, number>();
    const suppBalMap = new Map<string, number>();
    const poCust = Array.isArray(partyOutstanding?.customers)
      ? partyOutstanding.customers
      : Array.isArray(partyOutstanding?.debtors)
        ? partyOutstanding.debtors
        : [];
    const poSupp = Array.isArray(partyOutstanding?.suppliers)
      ? partyOutstanding.suppliers
      : Array.isArray(partyOutstanding?.creditors)
        ? partyOutstanding.creditors
        : [];

    poCust.forEach((c: any) => {
      const k = String(c.customer_name || c.party || c.name || '').trim().toLowerCase();
      if (k) custBalMap.set(k, Number(c.outstanding ?? c.outstanding_balance ?? c.balance ?? 0));
    });
    poSupp.forEach((s: any) => {
      const k = String(s.supplier_name || s.party || s.name || '').trim().toLowerCase();
      if (k) suppBalMap.set(k, Number(s.outstanding ?? s.outstanding_balance ?? s.balance ?? 0));
    });

    for (const c of customers) {
      const name = String(c.customer_name || '').trim();
      if (!name) continue;
      const lower = name.toLowerCase();
      seen.add(`P:${lower}`);
      const partyRows = directoryEntries.filter((g) => (g.party || '').trim().toLowerCase() === lower);
      const debtorRows = partyRows.filter((g) => (g.account || '').toLowerCase() === 'debtors');
      const glNet = debtorRows.reduce((s, r) => s + Number(r.debit || 0) - Number(r.credit || 0), 0);
      const custObjBal = Number((c as any).outstanding_balance ?? (c as any).balance ?? 0);
      const exactBal = custBalMap.has(lower)
        ? (custBalMap.get(lower) || 0)
        : Math.abs(glNet) > 0.009
          ? glNet
          : custObjBal;
      const gstParts = [
        c.gstin ? `GSTIN: ${c.gstin}` : 'Unregistered',
        (c as any).gst_category || '',
        c.city || '',
      ].filter(Boolean);
      items.push({
        key: `CUST:${name}`,
        name,
        underGroup: 'Sundry Debtors',
        folder: 'DEBTORS',
        badgeColor: '#0369a1',
        badgeBg: '#e0f2fe',
        filterType: 'PARTY',
        gstAndInfo: gstParts.join(' • '),
        netBalance: exactBal,
        txCount: partyRows.length,
      });
    }

    for (const s of suppliers) {
      const name = String(s.supplier_name || '').trim();
      if (!name) continue;
      const lower = name.toLowerCase();
      seen.add(`P:${lower}`);
      const partyRows = directoryEntries.filter((g) => (g.party || '').trim().toLowerCase() === lower);
      const creditorRows = partyRows.filter((g) => (g.account || '').toLowerCase() === 'creditors');
      const glNet = creditorRows.reduce((sum, r) => sum + Number(r.debit || 0) - Number(r.credit || 0), 0);
      const suppObjBal = Number((s as any).outstanding_balance ?? (s as any).balance ?? 0);
      const exactBal = suppBalMap.has(lower)
        ? -Math.abs(suppBalMap.get(lower) || 0)
        : Math.abs(glNet) > 0.009
          ? glNet
          : (suppObjBal !== 0 ? -Math.abs(suppObjBal) : 0);
      const gstParts = [
        s.gstin ? `GSTIN: ${s.gstin}` : 'Unregistered',
        (s as any).gst_category || '',
        s.city || '',
      ].filter(Boolean);
      items.push({
        key: `SUPP:${name}`,
        name,
        underGroup: 'Sundry Creditors',
        folder: 'CREDITORS',
        badgeColor: '#b91c1c',
        badgeBg: '#fee2e2',
        filterType: 'PARTY',
        gstAndInfo: gstParts.join(' • '),
        netBalance: exactBal,
        txCount: partyRows.length,
      });
    }

    // Collect Staff/Workers & Misc Contractors from Payments as well as GL
    const payWorkerNames = new Set<string>();
    const payMiscNames = new Set<string>();
    const payNetMap = new Map<string, { net: number; count: number; info: string }>();

    for (const p of payments) {
      const pName = String(p.party_name || '').trim();
      if (!pName || pName === '-') continue;
      const pLower = pName.toLowerCase();
      const ptLower = String(p.party_type || '').toLowerCase();
      const amt = Number((p as any).paid_amount ?? (p as any).amount ?? (p as any).net_amount ?? 0);
      const signed = p.payment_type === 'Receive' ? -amt : amt;

      if (ptLower.includes('employee') || ptLower.includes('staff') || ptLower.includes('worker')) {
        payWorkerNames.add(pName);
      } else if (ptLower.includes('misc') || ptLower.includes('contractor') || ptLower.includes('other')) {
        payMiscNames.add(pName);
      }

      const prev = payNetMap.get(pLower) || { net: 0, count: 0, info: p.party_type || 'Payment Ledger' };
      prev.net += signed;
      prev.count += 1;
      payNetMap.set(pLower, prev);
    }

    const divisionUnitNames = (businessUnits || [])
      .filter((u) => Boolean(u?.name))
      .filter((u) => directoryEntries.some((g) => normalizePartyKey((g as any).division_name || (g as any).unit_name || g.party) === normalizePartyKey(u.name)))
      .map((u) => String(u.name).trim());

    const extraParties = Array.from(new Set([
      ...allPartyNames,
      ...Array.from(payWorkerNames),
      ...workerMasterNames,
      ...divisionUnitNames,
      ...directoryEntries.map((g) => g.party).filter((p): p is string => Boolean(p && p.trim() && p !== '-')),
      ...Object.values(staffPayrollMap).map((v) => v.displayName),
      ...Array.from(payMiscNames),
    ]));

    const allAccounts = Array.from(new Set([
      'Sales Income',
      'Purchases',
      'Cost of Goods Sold',
      'Output GST',
      'Input GST',
      'Freight & Adjustments',
      'Direct Labour Payable',
      'Manufacturing Overheads',
      'Cash Account',
      'Bank Account',
      ...bankAccounts.map((b: any) => b.account_name ? `Bank - ${b.account_name}` : '').filter(Boolean),
      ...directoryEntries.map((g) => g.account).filter(Boolean),
    ]));
    const allAccountKeys = new Set(allAccounts.map((acc) => acc.trim().toLowerCase()));

    for (const rawName of extraParties) {
      const name = rawName.replace(/[\s\u00A0]+/g, ' ').trim();
      const lower = normalizePartyKey(name);
      if (!lower || seen.has(`P:${lower}`)) continue;
      seen.add(`P:${lower}`);

      const isNamedDivision = isDivisionLedgerName(name);
      const rows = isNamedDivision
        ? getDivisionStatementRows(directoryEntries, name)
        : directoryEntries.filter((g) => normalizePartyKey(g.party) === lower);
      const hint = rows.map((r) => `${r.party_type || ''} ${r.account || ''} ${r.voucher_type || ''} ${r.remarks || ''}`).join(' ').toLowerCase();
      const glNet = rows.reduce((sum, row) => sum + Number(row.debit || 0) - Number(row.credit || 0), 0);
      const staffNet = getStaffLedgerBalance(rows);
      const payStat = payNetMap.get(lower) || staffPayrollMap[lower];
      const txCount = rows.length > 0 ? rows.length : (payStat?.count || 0);
      const isDivisionParty =
        isNamedDivision ||
        rows.some((row) => String(row.party_type || '').toLowerCase().includes('division')) ||
        lower === 'head office' ||
        lower === 'ho' ||
        lower.includes('division') ||
        lower.includes('branch') ||
        lower.includes('unit');
      const isWorker =
        !isDivisionParty && (
          payWorkerNames.has(name) ||
          workerMasterNames.some((worker) => normalizePartyKey(worker) === lower) ||
          Boolean(staffPayrollMap[lower]) ||
          rows.some(isEmployeeLedgerRow) ||
          hint.includes('salary') ||
          hint.includes('wages') ||
          hint.includes('worker') ||
          hint.includes('staff') ||
          hint.includes('employee')
        );

      // Lenders (Loan Payable - <Name>) and Partners (Partner Capital - <Name> / Fixed Assets)
      // already have dedicated Chart of Accounts ledgers; skip duplicate party entries when all
      // their rows are covered by those accounts so balances & folder totals are never double-counted.
      const isCoveredByDedicatedAccount =
        !isDivisionParty &&
        !isWorker &&
        rows.length > 0 &&
        rows.every((r) => {
          const accLower = (r.account || '').trim().toLowerCase();
          return (
            allAccountKeys.has(accLower) &&
            (accLower.startsWith('loan payable -') ||
              accLower.startsWith('partner capital -') ||
              accLower.includes('fixed asset'))
          );
        });
      if (isCoveredByDedicatedAccount) continue;

      const net = rows.length > 0
        ? isWorker ? staffNet : glNet
        : (payStat?.net || 0);

      const isBankOrOffice =
        lower.includes('partner') || hint.includes('partner') ||
        lower.includes('bank') || lower.includes('hdfc') || lower.includes('icici') ||
        lower.includes('kotak') || lower.includes('sbi') || lower.includes('axis') ||
        lower.includes('head office') || lower === 'ho' || lower.includes('branch') ||
        lower.includes('division') || lower.includes('unit') ||
        lower.includes('cash') || lower.includes('capital') || lower.includes('loan');

      if (isWorker) {
        items.push({
          key: `STAFF:${name}`,
          name,
          underGroup: 'Staff & Workers',
          folder: 'STAFF',
          badgeColor: '#0f766e',
          badgeBg: '#ccfbf1',
          filterType: 'PARTY',
          gstAndInfo: staffPayrollMap[lower]?.info || 'Employee Payroll & Advances',
          netBalance: net,
          txCount,
        });
      } else if (isBankOrOffice || isDivisionParty) {
        const isLenderOrLoan = hint.includes('lender') || lower.includes('loan') || hint.includes('loan payable') || hint.includes('udhari');
        const isBank = !isLenderOrLoan && (lower.includes('bank') || lower.includes('hdfc') || lower.includes('icici') || lower.includes('kotak') || lower.includes('sbi') || lower.includes('axis'));
        const isBranch = isDivisionParty || lower.includes('head office') || lower === 'ho' || lower.includes('branch') || lower.includes('division') || lower.includes('unit');
        items.push({
          key: `BANKCAP:${name}`,
          name,
          underGroup: isLenderOrLoan ? 'Loans (Liability)' : isBank ? 'Bank Accounts' : isBranch ? 'Branch / Division Account' : 'Capital Account (Partner)',
          folder: 'BANK_CAPITAL',
          badgeColor: '#6d28d9',
          badgeBg: '#ede9fe',
          filterType: 'PARTY',
          gstAndInfo: isLenderOrLoan ? 'Secured / Unsecured Loans' : isBank ? 'Bank Book & Transfers' : isBranch ? 'Head Office / Inter-Division Transfers & Unit Payments' : 'Partner Capital & Drawings',
          netBalance: net,
          txCount,
        });
      } else {
        items.push({
          key: `MISC:${name}`,
          name,
          underGroup: 'Misc / Contractors',
          folder: 'MISC',
          badgeColor: '#b45309',
          badgeBg: '#fef3c7',
          filterType: 'PARTY',
          gstAndInfo: 'Transport, Canteen & Service Contractors',
          netBalance: net,
          txCount,
        });
      }
    }

    for (const acc of allAccounts) {
      const lower = acc.toLowerCase();
      if (seen.has(`A:${lower}`) || lower === 'debtors' || lower === 'creditors') continue;
      seen.add(`A:${lower}`);

      const rows = directoryEntries.filter((g) => (g.account || '').trim().toLowerCase() === lower);
      const net = rows.reduce((sum, r) => sum + Number(r.debit || 0) - Number(r.credit || 0), 0);

      // Classify bank ledgers (e.g. "Bank - KOTAK Sales & Pur", "Bank - HDFC- Capital & Loan Account")
      // before loan/capital/sales keywords so account name words never misroute the group.
      const isExplicitBankAcc = lower === 'bank account' || lower.startsWith('bank -');
      const isLoanAcc = !isExplicitBankAcc && lower.includes('loan');
      const isCapitalAcc = !isExplicitBankAcc && (lower.includes('capital') || lower.includes('drawing'));
      const isFixedAssetAcc = !isExplicitBankAcc && (lower.includes('fixed asset') || lower.includes('asset'));
      const isCashAcc = !isExplicitBankAcc && lower.includes('cash');
      const isBankAcc = isExplicitBankAcc || (!isLoanAcc && lower.includes('bank'));
      const isBankOrCap = isBankAcc || isCashAcc || isCapitalAcc || isLoanAcc || isFixedAssetAcc;

      let underGroup = 'Direct / Indirect Expenses';
      let info = 'Expense Ledger';
      if (isLoanAcc) { underGroup = 'Loans (Liability)'; info = 'Secured / Unsecured Loans'; }
      else if (isBankAcc) { underGroup = 'Bank Accounts'; info = 'Bank Book'; }
      else if (isCashAcc) { underGroup = 'Cash-in-Hand'; info = 'Petty & Counter Cash'; }
      else if (isCapitalAcc) { underGroup = 'Capital Account'; info = 'Owners & Partners Equity'; }
      else if (isFixedAssetAcc) { underGroup = 'Fixed Assets'; info = 'Company & Partner Fixed Assets'; }
      else if (lower.includes('sales')) { underGroup = 'Sales Accounts'; info = 'Revenue & Sales'; }
      else if (lower.includes('purchase')) { underGroup = 'Purchase Accounts'; info = 'Direct Purchases'; }
      else if (lower.includes('gst') || lower.includes('tds')) { underGroup = 'Duties & Taxes'; info = 'GST / Statutory Tax Ledger'; }

      items.push({
        key: `ACC:${acc}`,
        name: acc,
        underGroup,
        folder: isBankOrCap ? 'BANK_CAPITAL' : 'EXPENSES',
        badgeColor: isBankOrCap ? '#1d4ed8' : '#4338ca',
        badgeBg: isBankOrCap ? '#dbeafe' : '#e0e7ff',
        filterType: 'ACCOUNT',
        gstAndInfo: info,
        netBalance: net,
        txCount: rows.length,
      });
    }

    return items;
  }, [customers, suppliers, partyOutstanding, allPartyNames, directoryEntries, bankAccounts, payments, workerMasterNames, staffPayrollMap, businessUnits, nonHoDivisionKeys]);

  const folderCards = useMemo(() => {
    const calcStats = (fn: (i: LedgerRowItem) => boolean) => {
      const list = masterLedgers.filter(fn);
      const receivable = list.filter((i) => i.netBalance > 0).reduce((s, i) => s + i.netBalance, 0);
      const payable = list.filter((i) => i.netBalance < 0).reduce((s, i) => s + Math.abs(i.netBalance), 0);
      return { count: list.length, receivable, payable };
    };

    return [
      {
        key: 'ALL' as FolderKey,
        title: 'ALL LEDGERS',
        subtitle: 'Complete Chart of Accounts & Party Directory',
        accent: '#0f172a',
        bg: '#f8fafc',
        icon: <FolderOpen size={22} />,
        ...calcStats(() => true),
      },
      {
        key: 'DEBTORS' as FolderKey,
        title: 'SUNDRY DEBTORS (Customers)',
        subtitle: 'Accounts Receivable — Customer Balances',
        accent: '#0369a1',
        bg: '#f0f9ff',
        icon: <Users size={22} />,
        ...calcStats((i) => i.folder === 'DEBTORS'),
      },
      {
        key: 'CREDITORS' as FolderKey,
        title: 'SUNDRY CREDITORS (Suppliers)',
        subtitle: 'Accounts Payable — Vendor & Supplier Balances',
        accent: '#b91c1c',
        bg: '#fef2f2',
        icon: <Truck size={22} />,
        ...calcStats((i) => i.folder === 'CREDITORS'),
      },
      {
        key: 'MISC' as FolderKey,
        title: 'MISC / CONTRACTORS',
        subtitle: 'Transport, Canteen, Job-Work & Service Vendors',
        accent: '#b45309',
        bg: '#fffbeb',
        icon: <Wrench size={22} />,
        ...calcStats((i) => i.folder === 'MISC'),
      },
      {
        key: 'STAFF' as FolderKey,
        title: 'STAFF & WORKERS',
        subtitle: 'Employee Salaries, Wages & Advances',
        accent: '#0f766e',
        bg: '#f0fdfa',
        icon: <Users size={22} />,
        ...calcStats((i) => i.folder === 'STAFF'),
      },
      {
        key: 'EXPENSES' as FolderKey,
        title: 'EXPENSES, PURCHASE & GST',
        subtitle: 'Direct/Indirect Expenses, Sales, Purchases & Taxes',
        accent: '#4338ca',
        bg: '#eef2ff',
        icon: <Receipt size={22} />,
        ...calcStats((i) => i.folder === 'EXPENSES'),
      },
      {
        key: 'BANK_CAPITAL' as FolderKey,
        title: 'BANK, CASH & PARTNERS',
        subtitle: 'Bank Books, Cash-in-Hand, Capital & Loans',
        accent: '#6d28d9',
        bg: '#f5f3ff',
        icon: <Landmark size={22} />,
        ...calcStats((i) => i.folder === 'BANK_CAPITAL'),
      },
    ];
  }, [masterLedgers]);

  const filteredFolderList = useMemo(() => {
    const q = directorySearch.trim().toLowerCase();
    return masterLedgers.filter((item) => {
      if (selectedFolder !== 'ALL' && item.folder !== selectedFolder) return false;
      if (q && !`${item.name} ${item.underGroup} ${item.gstAndInfo}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [masterLedgers, selectedFolder, directorySearch]);

  const datedStaffGlRows = useMemo(() => staffGlRows.filter((row) => {
    const d = String(row.posting_date || '').slice(0, 10);
    if (fromDate && d && d < fromDate) return false;
    if (toDate && d && d > toDate) return false;
    return true;
  }), [staffGlRows, fromDate, toDate]);

  const combinedGlEntries = useMemo(() => {
    let baseEntries = glEntries;
    if (glPartyFilter !== 'all' && isDivisionLedgerName(glPartyFilter) && allGlCache.length > 0) {
      const seenIds = new Set(glEntries.map((g) => g.id));
      const datedCache = allGlCache.filter((row) => {
        if (seenIds.has(row.id)) return false;
        const d = String(row.posting_date || '').slice(0, 10);
        if (fromDate && d && d < fromDate) return false;
        if (toDate && d && d > toDate) return false;
        return true;
      });
      baseEntries = [...glEntries, ...datedCache];
    }
    return mergeUniqueSalaryLedgerRows(baseEntries, datedStaffGlRows);
  }, [glEntries, allGlCache, glPartyFilter, fromDate, toDate, datedStaffGlRows, nonHoDivisionKeys]);
  const filteredRawEntries = useMemo(() => {
    let base = combinedGlEntries;
    if (glAccountFilter && glAccountFilter !== 'all') {
      base = base.filter((g) => exactAccountMatch(g.account || '', glAccountFilter));
    }
    if (glPartyFilter && glPartyFilter !== 'all') {
      if (isDivisionLedgerName(glPartyFilter)) {
        base = getDivisionStatementRows(base, glPartyFilter);
      } else {
        base = base.filter((g) => normalizePartyKey(g.party) === normalizePartyKey(glPartyFilter));
      }
    }
    const q = glSearchText.trim().toLowerCase();
    if (!q) return base;
    return base.filter((g) =>
      `${g.posting_date} ${g.voucher_type} ${g.voucher_no} ${g.account} ${g.party || ''} ${g.remarks || ''} ${g.deduction_details || ''}`.toLowerCase().includes(q)
    );
  }, [combinedGlEntries, glAccountFilter, glPartyFilter, glSearchText, nonHoDivisionKeys]);

  const chronoEntries = useMemo(() => [...filteredRawEntries].sort(
    (a, b) => String(a.posting_date || '').localeCompare(String(b.posting_date || '')) || (Number(a.id || 0) - Number(b.id || 0))
  ), [filteredRawEntries]);

  const statementResult = useMemo(
    () => buildStatementVoucherGroups(filteredRawEntries, invoices, purchases, symbol, glAccountFilter),
    [filteredRawEntries, invoices, purchases, symbol, glAccountFilter],
  );

  const { displayedGlEntries, effectiveDebit, effectiveCredit, effectiveClosing, effectiveGross, effectiveTax, effectiveDeduction, monthlySummary } = useMemo(() => {
    let calcDebit = 0;
    let calcCredit = 0;
    let calcRunning = 0;

    const chronoWithBal = chronoEntries.map((row) => {
      const dr = Number(row.debit || 0);
      const cr = Number(row.credit || 0);
      calcDebit += dr;
      calcCredit += cr;
      calcRunning += (dr - cr);
      return { ...row, balance: Number(calcRunning.toFixed(2)) };
    });

    const hasGrouped = groupByVoucher && statementResult.groups.length > 0;
    const hasRows = chronoEntries.length > 0;

    return {
      displayedGlEntries: [...chronoWithBal].reverse(),
      effectiveDebit: hasGrouped ? statementResult.totals.debit : (hasRows ? calcDebit : totalDebit),
      effectiveCredit: hasGrouped ? statementResult.totals.credit : (hasRows ? calcCredit : totalCredit),
      effectiveClosing: hasGrouped ? statementResult.totals.closing : (hasRows ? calcRunning : closingBalance),
      effectiveGross: statementResult.totals.gross,
      effectiveTax: statementResult.totals.tax,
      effectiveDeduction: statementResult.totals.deduction,
      monthlySummary: statementResult.monthlySummary,
    };
  }, [chronoEntries, groupByVoucher, statementResult, totalDebit, totalCredit, closingBalance]);

  const applyPeriodPreset = (val: typeof periodPreset) => {
    setPeriodPreset(val);
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    if (val === 'ALL') {
      setDayPicker(''); setMonthPicker(''); setYearPicker(''); setFyPicker('');
      setFromDate(''); setToDate('');
    } else if (val === 'TODAY') {
      const iso = `${y}-${m}-${d}`;
      setDayPicker(iso); setMonthPicker(''); setYearPicker(''); setFyPicker('');
      setFromDate(iso); setToDate(iso);
    } else if (val === 'THIS_MONTH') {
      setDayPicker(''); setMonthPicker(`${y}-${m}`); setYearPicker(''); setFyPicker('');
      setFromDate(`${y}-${m}-01`); setToDate(`${y}-${m}-${new Date(y, now.getMonth() + 1, 0).getDate()}`);
    } else if (val === 'LAST_MONTH') {
      const prev = new Date(y, now.getMonth() - 1, 1);
      const py = prev.getFullYear();
      const pm = String(prev.getMonth() + 1).padStart(2, '0');
      setDayPicker(''); setMonthPicker(`${py}-${pm}`); setYearPicker(''); setFyPicker('');
      setFromDate(`${py}-${pm}-01`);
      setToDate(`${py}-${pm}-${new Date(py, prev.getMonth() + 1, 0).getDate()}`);
    } else if (val === 'THIS_YEAR') {
      setDayPicker(''); setMonthPicker(''); setYearPicker(String(y)); setFyPicker('');
      setFromDate(`${y}-01-01`); setToDate(`${y}-12-31`);
    } else if (val === 'FY_2026_27') {
      setDayPicker(''); setMonthPicker(''); setYearPicker(''); setFyPicker('2026-27');
      setFromDate('2026-04-01'); setToDate('2027-03-31');
    } else if (val === 'FY_2025_26') {
      setDayPicker(''); setMonthPicker(''); setYearPicker(''); setFyPicker('2025-26');
      setFromDate('2025-04-01'); setToDate('2026-03-31');
    } else if (val === 'FY_2024_25') {
      setDayPicker(''); setMonthPicker(''); setYearPicker(''); setFyPicker('2024-25');
      setFromDate('2024-04-01'); setToDate('2025-03-31');
    }
  };

  const applyDayFilter = (isoDate: string) => {
    setDayPicker(isoDate);
    setMonthPicker(''); setYearPicker(''); setFyPicker('');
    if (!isoDate) { setPeriodPreset('ALL'); setFromDate(''); setToDate(''); return; }
    setPeriodPreset('DAY');
    setFromDate(isoDate);
    setToDate(isoDate);
  };

  const applyMonthFilter = (ym: string) => {
    setMonthPicker(ym);
    setDayPicker(''); setYearPicker(''); setFyPicker('');
    if (!ym) { setPeriodPreset('ALL'); setFromDate(''); setToDate(''); return; }
    const [yy, mm] = ym.split('-').map(Number);
    const lastDay = new Date(yy, mm, 0).getDate();
    setPeriodPreset('MONTH');
    setFromDate(`${ym}-01`);
    setToDate(`${ym}-${String(lastDay).padStart(2, '0')}`);
  };

  const applyYearFilter = (yr: string) => {
    setYearPicker(yr);
    setDayPicker(''); setMonthPicker(''); setFyPicker('');
    if (!yr) { setPeriodPreset('ALL'); setFromDate(''); setToDate(''); return; }
    setPeriodPreset('YEAR');
    setFromDate(`${yr}-01-01`);
    setToDate(`${yr}-12-31`);
  };

  const applyFyFilter = (fy: string) => {
    setFyPicker(fy);
    setDayPicker(''); setMonthPicker(''); setYearPicker('');
    if (!fy) { setPeriodPreset('ALL'); setFromDate(''); setToDate(''); return; }
    const startYear = Number(fy.split('-')[0]);
    setPeriodPreset(fy === '2026-27' ? 'FY_2026_27' : fy === '2025-26' ? 'FY_2025_26' : 'FY_2024_25');
    setFromDate(`${startYear}-04-01`);
    setToDate(`${startYear + 1}-03-31`);
  };

  const periodLabel = useMemo(() => {
    if (dayPicker) return `Day: ${dayPicker}`;
    if (monthPicker) return `Month: ${monthPicker}`;
    if (yearPicker) return `Year: ${yearPicker}`;
    if (fyPicker) return `FY ${fyPicker} (${fromDate} to ${toDate})`;
    if (fromDate || toDate) return `${fromDate || 'Start'} to ${toDate || 'Today'}`;
    return 'All Time';
  }, [dayPicker, monthPicker, yearPicker, fyPicker, fromDate, toDate]);

  const openLedgerStatement = (item: LedgerRowItem) => {
    if (item.filterType === 'PARTY') {
      setGlPartyFilter(item.name);
      if (item.folder === 'DEBTORS') setGlAccountFilter('Debtors');
      else if (item.folder === 'CREDITORS') setGlAccountFilter('Creditors');
      else setGlAccountFilter('all');
    } else {
      setGlAccountFilter(item.name);
      setGlPartyFilter('all');
    }
    setViewStep('STATEMENT');
  };

  const activeLedgerTitle = glPartyFilter !== 'all'
    ? glPartyFilter
    : glAccountFilter !== 'all'
      ? glAccountFilter
      : 'All Ledgers (Day Book)';

  const activePartyMeta = useMemo(
    () => masterLedgers.find((m) => m.name.toLowerCase() === activeLedgerTitle.toLowerCase()),
    [masterLedgers, activeLedgerTitle]
  );

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ fontSize: '24px', fontWeight: 'bold', margin: '0 0 4px 0', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <BookOpen size={22} color="#0f766e" />
            {viewStep === 'FOLDERS' && 'General Ledger — Account Groups'}
            {viewStep === 'LIST' && `General Ledger — ${folderCards.find((f) => f.key === selectedFolder)?.title || 'Ledgers'}`}
            {viewStep === 'STATEMENT' && `Ledger Statement — ${activeLedgerTitle}`}
          </h1>
          <p style={{ margin: 0, color: '#64748b', fontSize: '13.5px' }}>
            {viewStep === 'STATEMENT' && activePartyMeta
              ? `${activePartyMeta.underGroup} • ${activePartyMeta.gstAndInfo}`
              : 'Chart of Accounts • Receivable (Dr) & Payable (Cr) Balances'}
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          {viewStep !== 'FOLDERS' && (
            <button
              onClick={() => {
                setGlPartyFilter('all');
                setGlAccountFilter('all');
                if (viewStep === 'STATEMENT') setViewStep('LIST');
                else setViewStep('FOLDERS');
              }}
              style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#f1f5f9', color: '#0f172a', border: '1px solid #cbd5e1', padding: '9px 14px', borderRadius: '6px', cursor: 'pointer', fontWeight: '700', fontSize: '13px' }}
            >
              <ArrowLeft size={15} /> {viewStep === 'STATEMENT' ? 'Back to Ledger List (Esc)' : 'Back to Folders (Esc)'}
            </button>
          )}
          <button
            onClick={() => {
              setGlPartyFilter('all');
              setGlAccountFilter('all');
              setViewStep('STATEMENT');
            }}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#334155', color: '#fff', border: 'none', padding: '9px 14px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '13px' }}
          >
            <Building2 size={15} /> Full Day Book
          </button>
          <button
            onClick={onNewJournalEntry}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#0f766e', color: '#fff', border: 'none', padding: '9px 14px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '13px' }}
          >
            <Plus size={15} /> New Journal / Misc Entry
          </button>
        </div>
      </div>

      {viewStep === 'FOLDERS' && (
        <div>
          <div style={{ background: '#fff', padding: '14px 16px', borderRadius: '10px', border: '1px solid #e2e8f0', marginBottom: '18px', display: 'flex', gap: '12px', alignItems: 'center' }}>
            <Search size={18} color="#64748b" />
            <input
              type="text"
              placeholder="Search any Customer, Supplier, Contractor, Staff, GSTIN or Account..."
              value={directorySearch}
              onChange={(e) => {
                setDirectorySearch(e.target.value);
                if (e.target.value.trim()) {
                  setSelectedFolder('ALL');
                  setViewStep('LIST');
                }
              }}
              style={{ width: '100%', border: 'none', outline: 'none', fontSize: '14px', color: '#0f172a' }}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '16px' }}>
            {folderCards.map((card) => (
              <div
                key={card.key}
                onClick={() => {
                  setSelectedFolder(card.key);
                  setDirectorySearch('');
                  setViewStep('LIST');
                }}
                style={{
                  background: '#fff',
                  borderRadius: '12px',
                  border: '1px solid #e2e8f0',
                  borderLeft: `5px solid ${card.accent}`,
                  padding: '18px 20px',
                  cursor: 'pointer',
                  boxShadow: '0 1px 3px rgba(15, 23, 42, 0.04)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <div style={{ background: card.bg, color: card.accent, padding: '10px', borderRadius: '10px' }}>
                      {card.icon}
                    </div>
                    <div>
                      <div style={{ fontSize: '15px', fontWeight: '800', color: '#0f172a' }}>{card.title}</div>
                      <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>{card.subtitle}</div>
                    </div>
                  </div>
                  <span style={{ background: card.bg, color: card.accent, fontWeight: '800', fontSize: '12px', padding: '4px 10px', borderRadius: '999px' }}>
                    {card.count} Ledgers
                  </span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed #e2e8f0', paddingTop: '10px', marginTop: '8px', fontSize: '12.5px' }}>
                  <div>
                    <span style={{ color: '#64748b' }}>Receivable (Dr): </span>
                    <strong style={{ color: '#15803d' }}>+{symbol} {formatINR(card.receivable)}</strong>
                  </div>
                  <div>
                    <span style={{ color: '#64748b' }}>Payable (Cr): </span>
                    <strong style={{ color: '#dc2626' }}>-{symbol} {formatINR(card.payable)}</strong>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {viewStep === 'LIST' && (
        <div>
          <div style={{ background: '#fff', padding: '14px 16px', borderRadius: '10px', border: '1px solid #e2e8f0', marginBottom: '16px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '12px' }}>
              {folderCards.map((f) => (
                <button
                  key={f.key}
                  onClick={() => setSelectedFolder(f.key)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '999px',
                    fontSize: '12px',
                    fontWeight: '700',
                    border: selectedFolder === f.key ? `1.5px solid ${f.accent}` : '1px solid #cbd5e1',
                    background: selectedFolder === f.key ? f.accent : '#f8fafc',
                    color: selectedFolder === f.key ? '#fff' : '#334155',
                    cursor: 'pointer',
                  }}
                >
                  {f.title} ({f.count})
                </button>
              ))}
            </div>

            <div style={{ position: 'relative' }}>
              <Search size={15} style={{ position: 'absolute', left: '12px', top: '11px', color: '#94a3b8' }} />
              <input
                type="text"
                placeholder="Search Ledger Name, Group, GSTIN, Tax Category or City..."
                value={directorySearch}
                onChange={(e) => setDirectorySearch(e.target.value)}
                style={{ width: '100%', padding: '9px 12px 9px 36px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '13.5px', boxSizing: 'border-box' }}
              />
            </div>
          </div>

          <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', overflowX: 'auto' }}>
            <table className="gl-fixed-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left', color: '#475569' }}>
                  <th style={{ padding: '11px 12px', width: '48px' }}>No.</th>
                  <th style={{ padding: '11px 12px', width: '22%' }}>Ledger Name</th>
                  <th style={{ padding: '11px 12px', width: '16%' }}>Under (Group)</th>
                  <th style={{ padding: '11px 12px', width: '26%' }}>GSTIN &amp; Tax Details</th>
                  <th style={{ padding: '11px 12px', width: '22%', textAlign: 'right' }}>Net Balance (Receivable / Payable)</th>
                  <th style={{ padding: '11px 12px', width: '125px', textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredFolderList.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ padding: '28px', textAlign: 'center', color: '#64748b' }}>
                      No ledgers found in this group.
                    </td>
                  </tr>
                ) : (
                  filteredFolderList.map((item, idx) => {
                    const isReceivable = item.netBalance > 0.009;
                    const isPayable = item.netBalance < -0.009;
                    return (
                      <tr
                        key={item.key}
                        onClick={() => openLedgerStatement(item)}
                        style={{ borderBottom: '1px solid #f1f5f9', cursor: 'pointer' }}
                      >
                        <td style={{ padding: '12px 16px', color: '#64748b', fontWeight: '600' }}>{idx + 1}</td>
                        <td style={{ padding: '12px 16px', fontWeight: '700', color: '#0f172a' }}>{item.name}</td>
                        <td style={{ padding: '12px 16px' }}>
                          <span style={{ background: item.badgeBg, color: item.badgeColor, padding: '4px 10px', borderRadius: '999px', fontSize: '11.5px', fontWeight: '700' }}>
                            {item.underGroup}
                          </span>
                        </td>
                        <td style={{ padding: '12px 16px', color: '#475569', fontSize: '12.5px' }}>{item.gstAndInfo}</td>
                        <td style={{ padding: '12px 16px', textAlign: 'right', fontWeight: '800' }}>
                          {isReceivable && (
                            <span style={{ color: '#15803d' }}>
                              +{symbol} {formatINR(item.netBalance)} Dr (Receivable)
                            </span>
                          )}
                          {isPayable && (
                            <span style={{ color: '#dc2626' }}>
                              -{symbol} {formatINR(item.netBalance)} Cr (Payable)
                            </span>
                          )}
                          {!isReceivable && !isPayable && (
                            <span style={{ color: '#64748b' }}>{symbol} 0.00 (Settled)</span>
                          )}
                        </td>
                        <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                          <button
                            onClick={(e) => { e.stopPropagation(); openLedgerStatement(item); }}
                            style={{ background: '#e0f2fe', color: '#0369a1', border: 'none', padding: '5px 12px', borderRadius: '6px', fontWeight: '700', fontSize: '12px', cursor: 'pointer' }}
                          >
                            View Ledger →
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {viewStep === 'STATEMENT' && (
        <div>
          <div style={{ background: '#fff', padding: '14px 16px', borderRadius: '10px', border: '1px solid #e2e8f0', marginBottom: '16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '12px', fontWeight: '700', color: '#475569', display: 'inline-flex', alignItems: 'center', gap: '4px', marginRight: '4px' }}>
                  <Calendar size={14} /> Period:
                </span>
                {([
                  ['ALL', 'All Time'],
                  ['TODAY', 'Today'],
                  ['THIS_MONTH', 'This Month'],
                  ['LAST_MONTH', 'Last Month'],
                  ['THIS_YEAR', `Year ${new Date().getFullYear()}`],
                  ['FY_2026_27', 'FY 2026-27'],
                  ['FY_2025_26', 'FY 2025-26'],
                ] as [typeof periodPreset, string][]).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => applyPeriodPreset(key)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: '600',
                      border: periodPreset === key ? '1px solid #0284c7' : '1px solid #cbd5e1',
                      background: periodPreset === key ? '#0284c7' : '#f8fafc',
                      color: periodPreset === key ? '#fff' : '#334155',
                      cursor: 'pointer',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  onClick={() => {
                    const exportData = statementResult.groups.map((g) => ({
                      Date: g.posting_date,
                      Voucher: `${g.voucher_type} #${g.voucher_no}`,
                      Status: g.paymentStatus,
                      Particulars: g.summaryText,
                      Party: g.party || '-',
                      [`Gross / Base (${symbol})`]: g.grossAmt,
                      [`Tax (${symbol})`]: g.taxAmt,
                      [`Other Cut (${symbol})`]: g.deductionAmt,
                      'Cut Details': g.deductionDetails || '-',
                      [`Debit (${symbol})`]: g.primaryDr,
                      [`Credit (${symbol})`]: g.primaryCr,
                      [`Net Balance (${symbol})`]: g.closingBal,
                    }));
                    exportToCSV(exportData, `Ledger_${activeLedgerTitle.replace(/\s+/g, '_')}`);
                  }}
                  style={{ display: 'flex', alignItems: 'center', gap: '5px', background: '#10b981', color: '#fff', border: 'none', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '12px' }}
                >
                  <Download size={14} /> Export CSV
                </button>
                <button
                  onClick={() => {
                    if (onOpenLedgerPrint) {
                      onOpenLedgerPrint({
                        entries: displayedGlEntries,
                        groups: statementResult.groups,
                        totals: statementResult.totals,
                        periodLabel,
                      });
                    } else {
                      setShowLedgerPrintModal(true);
                    }
                  }}
                  style={{ display: 'flex', alignItems: 'center', gap: '5px', background: '#0284c7', color: '#fff', border: 'none', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '12px' }}
                >
                  <Printer size={14} /> Print Statement
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '10px' }}>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '600', color: '#475569' }}>Day</label>
                <input
                  type="date"
                  value={dayPicker}
                  onChange={(e) => applyDayFilter(e.target.value)}
                  style={{ width: '100%', padding: '6px 7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', boxSizing: 'border-box', fontSize: '12px' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '600', color: '#475569' }}>Month</label>
                <input
                  type="month"
                  value={monthPicker}
                  onChange={(e) => applyMonthFilter(e.target.value)}
                  style={{ width: '100%', padding: '6px 7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', boxSizing: 'border-box', fontSize: '12px' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '600', color: '#475569' }}>Year</label>
                <select
                  value={yearPicker}
                  onChange={(e) => applyYearFilter(e.target.value)}
                  style={{ width: '100%', padding: '6px 7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', boxSizing: 'border-box', fontSize: '12px', background: '#fff' }}
                >
                  <option value="">All Years</option>
                  {[2027, 2026, 2025, 2024].map((yr) => (
                    <option key={yr} value={String(yr)}>{yr}</option>
                  ))}
                </select>
              </div>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '600', color: '#475569' }}>Financial Year (F.Y.)</label>
                <select
                  value={fyPicker}
                  onChange={(e) => applyFyFilter(e.target.value)}
                  style={{ width: '100%', padding: '6px 7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', boxSizing: 'border-box', fontSize: '12px', background: '#fff' }}
                >
                  <option value="">All F.Y.</option>
                  <option value="2026-27">FY 2026-27</option>
                  <option value="2025-26">FY 2025-26</option>
                  <option value="2024-25">FY 2024-25</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '600', color: '#475569' }}>From Date</label>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => { setPeriodPreset('CUSTOM'); setDayPicker(''); setMonthPicker(''); setYearPicker(''); setFyPicker(''); setFromDate(e.target.value); }}
                  style={{ width: '100%', padding: '6px 7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', boxSizing: 'border-box', fontSize: '12px' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '600', color: '#475569' }}>To Date</label>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => { setPeriodPreset('CUSTOM'); setDayPicker(''); setMonthPicker(''); setYearPicker(''); setFyPicker(''); setToDate(e.target.value); }}
                  style={{ width: '100%', padding: '6px 7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', boxSizing: 'border-box', fontSize: '12px' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '600', color: '#475569' }}>Search Voucher / Cuts</label>
                <input
                  type="text"
                  placeholder="INV, PUR, REQ, PF, PT..."
                  value={glSearchText}
                  onChange={(e) => setGlSearchText(e.target.value)}
                  style={{ width: '100%', padding: '6px 7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', boxSizing: 'border-box', fontSize: '12px' }}
                />
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px', marginBottom: '12px' }}>
            <div style={{ background: '#f0fdf4', padding: '14px 16px', borderRadius: '10px', border: '1px solid #bbf7d0' }}>
              <span style={{ fontSize: '12px', color: '#166534', fontWeight: '700' }}>Total Debit (+)</span>
              <h3 style={{ margin: '4px 0 0 0', fontSize: '20px', color: '#15803d' }}>
                +{symbol} {formatINR(effectiveDebit)}
              </h3>
            </div>
            <div style={{ background: '#fef2f2', padding: '14px 16px', borderRadius: '10px', border: '1px solid #fecaca' }}>
              <span style={{ fontSize: '12px', color: '#991b1b', fontWeight: '700' }}>Total Credit (-)</span>
              <h3 style={{ margin: '4px 0 0 0', fontSize: '20px', color: '#dc2626' }}>
                -{symbol} {formatINR(effectiveCredit)}
              </h3>
            </div>
            <div style={{ background: '#eff6ff', padding: '14px 16px', borderRadius: '10px', border: '1px solid #bfdbfe' }}>
              <span style={{ fontSize: '12px', color: '#1e40af', fontWeight: '700' }}>Net Closing Balance</span>
              <h3 style={{ margin: '4px 0 0 0', fontSize: '20px', color: effectiveClosing >= 0 ? '#15803d' : '#dc2626' }}>
                {effectiveClosing >= 0 ? '+' : '-'}{symbol} {formatINR(effectiveClosing)} {effectiveClosing >= 0 ? 'Dr (Receivable)' : 'Cr (Payable)'}
              </h3>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px', marginBottom: '16px' }}>
            <div style={{ background: '#f8fafc', padding: '9px 14px', borderRadius: '8px', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '12px', color: '#475569', fontWeight: '700' }}>Gross / Base Total</span>
              <strong style={{ fontSize: '13.5px', color: '#0f172a' }}>{symbol} {formatINR(effectiveGross)}</strong>
            </div>
            <div style={{ background: '#f0f9ff', padding: '9px 14px', borderRadius: '8px', border: '1px solid #bae6fd', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '12px', color: '#0369a1', fontWeight: '700' }}>Total Tax (GST / PT)</span>
              <strong style={{ fontSize: '13.5px', color: '#0369a1' }}>{symbol} {formatINR(effectiveTax)}</strong>
            </div>
            <div style={{ background: '#fffbeb', padding: '9px 14px', borderRadius: '8px', border: '1px solid #fde68a', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '12px', color: '#b45309', fontWeight: '700' }}>Other Cuts (PF / Adv / Disc)</span>
              <strong style={{ fontSize: '13.5px', color: '#b45309' }}>{symbol} {formatINR(effectiveDeduction)}</strong>
            </div>
            <div style={{ background: '#f8fafc', padding: '9px 14px', borderRadius: '8px', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '12px', color: '#475569', fontWeight: '700' }}>Period / Vouchers</span>
              <strong style={{ fontSize: '12.5px', color: '#0f172a' }}>{periodLabel} ({statementResult.groups.length})</strong>
            </div>
          </div>

          {monthlySummary.length > 0 && (
            <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '8px', marginBottom: '14px' }}>
              {monthlySummary.map((m) => {
                const net = m.plus - m.minus;
                return (
                  <div key={m.month} style={{ minWidth: '160px', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 12px', fontSize: '11.5px' }}>
                    <div style={{ fontWeight: '800', color: '#0f172a', marginBottom: '3px' }}>{m.month} ({m.count} tx)</div>
                    <div style={{ color: '#15803d', fontWeight: '600' }}>+{symbol}{m.plus.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</div>
                    <div style={{ color: '#dc2626', fontWeight: '600' }}>-{symbol}{m.minus.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</div>
                    <div style={{ borderTop: '1px dashed #e2e8f0', marginTop: '3px', paddingTop: '3px', fontWeight: '800', color: net >= 0 ? '#0284c7' : '#b91c1c' }}>
                      Net: {net >= 0 ? '+' : '-'}{symbol}{Math.abs(net).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
            <span style={{ fontSize: '12.5px', color: '#475569', fontWeight: '600' }}>
              {groupByVoucher
                ? 'Showing 1 clean line per Voucher (click any voucher row to expand Taxable + GST split lines)'
                : 'Showing all double-entry accounting & GST split lines'}
            </span>
            <button
              onClick={() => setGroupByVoucher((v) => !v)}
              style={{
                background: groupByVoucher ? '#e0f2fe' : '#f1f5f9',
                color: groupByVoucher ? '#0369a1' : '#334155',
                border: '1px solid #cbd5e1',
                borderRadius: '6px',
                padding: '5px 12px',
                fontSize: '12px',
                fontWeight: '700',
                cursor: 'pointer',
              }}
            >
              {groupByVoucher ? 'Mode: 1 Line / Voucher (Click to Expand)' : 'Mode: All Split Lines'}
            </button>
          </div>

          <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', tableLayout: 'auto' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '2px solid #cbd5e1', textAlign: 'left', color: '#334155', fontSize: '11.5px' }}>
                  <th style={{ padding: '9px 6px', width: '20px' }}></th>
                  <th style={{ padding: '9px 7px', whiteSpace: 'nowrap' }}>Date</th>
                  <th style={{ padding: '9px 7px', whiteSpace: 'nowrap' }}>Voucher</th>
                  <th style={{ padding: '9px 6px', textAlign: 'center', whiteSpace: 'nowrap' }}>Status</th>
                  <th style={{ padding: '9px 7px', minWidth: '140px' }}>Particulars &amp; Party</th>
                  <th style={{ padding: '9px 7px', textAlign: 'right', whiteSpace: 'nowrap' }}>Gross / Base ({symbol})</th>
                  <th style={{ padding: '9px 7px', textAlign: 'right', whiteSpace: 'nowrap' }}>Tax ({symbol})</th>
                  <th style={{ padding: '9px 7px', textAlign: 'right', whiteSpace: 'nowrap' }}>Other Cut ({symbol})</th>
                  <th style={{ padding: '9px 7px', textAlign: 'right', whiteSpace: 'nowrap' }}>Debit (+)</th>
                  <th style={{ padding: '9px 7px', textAlign: 'right', whiteSpace: 'nowrap' }}>Credit (-)</th>
                  <th style={{ padding: '9px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>Balance</th>
                </tr>
              </thead>
              <tbody>
                {(() => {
                  if (displayedGlEntries.length === 0) {
                    return (
                      <tr>
                        <td colSpan={11} style={{ padding: '26px', textAlign: 'center', color: '#64748b' }}>
                          No ledger transactions found for the selected party or period.
                        </td>
                      </tr>
                    );
                  }

                  if (!groupByVoucher) {
                    const expandedRaw: any[] = [];
                    for (const r of displayedGlEntries) {
                      expandedRaw.push(r);
                      const vt = String(r.voucher_type || '').toLowerCase();
                      const accL = String(r.account || '').toLowerCase();
                      const hasSibling = displayedGlEntries.some(
                        (x) => x.voucher_no === r.voucher_no && x.posting_date === r.posting_date && (x.account || '').toLowerCase() !== accL
                      );
                      if (!hasSibling && (accL === 'debtors' || accL === 'creditors') && (vt.includes('sales') || vt.includes('purchase') || vt.includes('note'))) {
                        const gross = Number(r.debit || 0) + Number(r.credit || 0);
                        if (gross > 0) {
                          const net = Number((gross / 1.18).toFixed(2));
                          const tax = Number((gross - net).toFixed(2));
                          const isDr = Number(r.debit || 0) > 0;
                          expandedRaw.push(
                            { ...r, id: `${r.id}_net`, account: vt.includes('credit note') ? 'Sales Return (Taxable)' : vt.includes('debit note') ? 'Purchase Return (Taxable)' : isDr ? 'Sales Income (Taxable)' : 'Purchases (Taxable)', remarks: 'Net Taxable Value', debit: isDr ? net : 0, credit: isDr ? 0 : net },
                            { ...r, id: `${r.id}_gst`, account: (vt.includes('credit note') || isDr) ? 'Output GST' : 'Input GST', remarks: 'GST Amount', debit: isDr ? tax : 0, credit: isDr ? 0 : tax }
                          );
                        }
                      }
                    }
                    return expandedRaw.map((r, idx) => {
                      const dr = Number(r.debit || 0);
                      const cr = Number(r.credit || 0);
                      const bal = Number(r.balance || 0);
                      const gAmt = Number(r.gross_amount || 0);
                      const tAmt = Number(r.tax_amount || 0);
                      const dAmt = Number(r.deduction_amount || 0);
                      const pStat = String(r.payment_status || 'POSTED');
                      return (
                        <tr key={`${r.id || idx}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '8px 6px', color: '#94a3b8' }}>•</td>
                          <td style={{ padding: '8px 7px', whiteSpace: 'nowrap' }}>{r.posting_date}</td>
                          <td style={{ padding: '8px 7px', whiteSpace: 'nowrap' }}>
                            <button
                              type="button"
                              title="Click to open & edit voucher"
                              onClick={(event) => {
                                event.stopPropagation();
                                onNavigateToVoucher(String(r.voucher_no || ''), String(r.voucher_type || ''), r);
                              }}
                              style={{ border: '1px solid #bfdbfe', borderRadius: '999px', background: '#eff6ff', color: '#1d4ed8', padding: '2px 8px', fontSize: '11px', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap', display: 'inline-block' }}
                            >
                              {r.voucher_type} #{String(r.voucher_no || '').replace(/^#/, '')}
                            </button>
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                            <span style={{
                              padding: '2px 6px',
                              borderRadius: '999px',
                              fontSize: '10px',
                              fontWeight: '800',
                              background: pStat === 'PAID' ? '#dcfce7' : pStat === 'UNPAID' ? '#fee2e2' : pStat === 'PARTIAL' ? '#fef3c7' : pStat === 'CONTRA' ? '#e0e7ff' : '#f1f5f9',
                              color: pStat === 'PAID' ? '#15803d' : pStat === 'UNPAID' ? '#b91c1c' : pStat === 'PARTIAL' ? '#b45309' : pStat === 'CONTRA' ? '#4338ca' : '#475569',
                            }}>
                              {pStat}
                            </span>
                          </td>
                          <td style={{ padding: '8px 7px' }}>{(() => { const { cleanRemarks, unitLabel } = formatGlRemarksAndUnit(r); return (<><div>{r.remarks ? `${r.account} — ${cleanRemarks}` : r.account}</div><div style={{ fontSize: '11px', color: '#64748b' }}>{r.party || '-'}{unitLabel ? ` • Unit: ${unitLabel}` : ''}</div></>); })()}</td>
                          <td style={{ padding: '8px 7px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: '600' }}>{gAmt > 0 ? formatINR(gAmt) : '-'}</td>
                          <td style={{ padding: '8px 7px', textAlign: 'right', whiteSpace: 'nowrap', color: '#0369a1', fontWeight: '600' }}>{tAmt > 0 ? formatINR(tAmt) : '-'}</td>
                          <td style={{ padding: '8px 7px', textAlign: 'right', color: '#b45309', fontWeight: '600' }}>{dAmt > 0 ? formatINR(dAmt) : '-'}</td>
                          <td style={{ padding: '8px 7px', textAlign: 'right', color: '#15803d', fontWeight: '700', whiteSpace: 'nowrap' }}>
                            {dr > 0 ? `+${symbol} ${formatINR(dr)}` : '-'}
                          </td>
                          <td style={{ padding: '8px 7px', textAlign: 'right', color: '#dc2626', fontWeight: '700', whiteSpace: 'nowrap' }}>
                            {cr > 0 ? `-${symbol} ${formatINR(cr)}` : '-'}
                          </td>
                          <td style={{ padding: '8px 8px', textAlign: 'right', fontWeight: '800', whiteSpace: 'nowrap', color: bal >= 0 ? '#15803d' : '#dc2626' }}>
                            {bal >= 0 ? '+' : '-'}{symbol} {formatINR(bal)} {bal >= 0 ? 'Dr' : 'Cr'}
                          </td>
                        </tr>
                      );
                    });
                  }

                  return statementResult.groups.map((grp) => {
                    const isOpen = Boolean(expandedVouchers[grp.vKey]);
                    const hasMultiple = grp.rows.length > 1;
                    const pStat = grp.paymentStatus || 'POSTED';
                    return (
                      <>
                        <tr
                          key={grp.vKey}
                          onClick={() => hasMultiple && setExpandedVouchers((prev) => ({ ...prev, [grp.vKey]: !prev[grp.vKey] }))}
                          style={{
                            borderBottom: '1px solid #e2e8f0',
                            background: isOpen ? '#f0fdfa' : '#fff',
                            cursor: hasMultiple ? 'pointer' : 'default',
                          }}
                        >
                          <td style={{ padding: '8px 6px', fontWeight: '800', color: '#0f766e' }}>
                            {hasMultiple ? (isOpen ? '▼' : '▶') : '•'}
                          </td>
                          <td style={{ padding: '8px 7px', whiteSpace: 'nowrap', fontWeight: '600' }}>{grp.posting_date}</td>
                          <td style={{ padding: '8px 7px', whiteSpace: 'nowrap' }}>
                            <button
                              type="button"
                              title="Click to open & edit voucher"
                              onClick={(event) => {
                                event.stopPropagation();
                                onNavigateToVoucher(String(grp.voucher_no || ''), String(grp.voucher_type || ''), grp.rows[0]);
                              }}
                              style={{ border: '1px solid #bfdbfe', borderRadius: '999px', background: '#eff6ff', color: '#1d4ed8', padding: '2px 8px', fontSize: '11px', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap', display: 'inline-block' }}
                            >
                              {grp.voucher_type} #{String(grp.voucher_no || '').replace(/^#/, '')}
                            </button>
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                            <span style={{
                              padding: '2px 6px',
                              borderRadius: '999px',
                              fontSize: '10px',
                              fontWeight: '800',
                              background: pStat === 'PAID' ? '#dcfce7' : pStat === 'UNPAID' ? '#fee2e2' : pStat === 'PARTIAL' ? '#fef3c7' : pStat === 'CONTRA' ? '#e0e7ff' : '#f1f5f9',
                              color: pStat === 'PAID' ? '#15803d' : pStat === 'UNPAID' ? '#b91c1c' : pStat === 'PARTIAL' ? '#b45309' : pStat === 'CONTRA' ? '#4338ca' : '#475569',
                            }}>
                              {pStat}
                            </span>
                          </td>
                          <td style={{ padding: '8px 7px', color: '#334155' }}>
                            <div style={{ fontWeight: '600' }}>{grp.summaryText}</div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginTop: '3px' }}>
                              {grp.party && grp.party !== '-' && (
                                <span style={{ fontSize: '11px', color: '#475569', fontWeight: '600' }}>{grp.party}</span>
                              )}
                              {grp.unitLabel && (
                                <span style={{ display: 'inline-block', background: '#e0f2fe', color: '#0369a1', fontSize: '10.5px', fontWeight: '700', padding: '1px 7px', borderRadius: '999px' }}>
                                  Unit: {grp.unitLabel}
                                </span>
                              )}
                            </div>
                          </td>
                          <td style={{ padding: '8px 7px', textAlign: 'right', fontWeight: '600', whiteSpace: 'nowrap', color: '#0f172a' }}>
                            {grp.grossAmt > 0 ? `${symbol} ${formatINR(grp.grossAmt)}` : '-'}
                          </td>
                          <td style={{ padding: '8px 7px', textAlign: 'right', whiteSpace: 'nowrap', color: '#0369a1', fontWeight: '600' }}>
                            {grp.taxAmt > 0 ? (
                              <>
                                <div>{symbol} {formatINR(grp.taxAmt)}</div>
                                {grp.taxLabel && <div style={{ fontSize: '10px', color: '#64748b' }}>{grp.taxLabel}</div>}
                              </>
                            ) : '-'}
                          </td>
                          <td style={{ padding: '8px 7px', textAlign: 'right', color: '#b45309', fontWeight: '600' }}>
                            {grp.deductionAmt > 0 ? (
                              <>
                                <div style={{ whiteSpace: 'nowrap' }}>{symbol} {formatINR(grp.deductionAmt)}</div>
                                {grp.deductionDetails && (
                                  <div style={{ fontSize: '10px', color: '#64748b', lineHeight: '1.25' }}>{grp.deductionDetails}</div>
                                )}
                              </>
                            ) : '-'}
                          </td>
                          <td style={{ padding: '8px 7px', textAlign: 'right', color: '#15803d', fontWeight: '700', whiteSpace: 'nowrap' }}>
                            {grp.primaryDr > 0 ? `+${symbol} ${formatINR(grp.primaryDr)}` : '-'}
                          </td>
                          <td style={{ padding: '8px 7px', textAlign: 'right', color: '#dc2626', fontWeight: '700', whiteSpace: 'nowrap' }}>
                            {grp.primaryCr > 0 ? `-${symbol} ${formatINR(grp.primaryCr)}` : '-'}
                          </td>
                          <td style={{ padding: '8px 8px', textAlign: 'right', fontWeight: '800', whiteSpace: 'nowrap', color: grp.closingBal >= 0 ? '#15803d' : '#dc2626' }}>
                            {grp.closingBal >= 0 ? '+' : '-'}{symbol} {formatINR(grp.closingBal)} {grp.closingBal >= 0 ? 'Dr' : 'Cr'}
                          </td>
                        </tr>
                        {isOpen && grp.rows.map((sub, sIdx) => {
                          const sDr = Number(sub.debit || 0);
                          const sCr = Number(sub.credit || 0);
                          return (
                            <tr key={`${grp.vKey}_sub_${sIdx}`} style={{ background: '#f8fafc', borderBottom: '1px solid #f1f5f9', fontSize: '11.5px', color: '#475569' }}>
                              <td style={{ padding: '7px 8px' }}></td>
                              <td style={{ padding: '7px 10px', whiteSpace: 'nowrap' }}>↳ Split</td>
                              <td style={{ padding: '7px 10px', fontWeight: '600' }}>{sub.account}</td>
                              <td style={{ padding: '7px 8px' }}></td>
                              <td style={{ padding: '7px 10px' }}>{sub.remarks || '-'}</td>
                              <td style={{ padding: '7px 10px', textAlign: 'right' }}>—</td>
                              <td style={{ padding: '7px 10px', textAlign: 'right' }}>—</td>
                              <td style={{ padding: '7px 10px', textAlign: 'right' }}>—</td>
                              <td style={{ padding: '7px 10px', textAlign: 'right', color: '#15803d', fontWeight: '600', whiteSpace: 'nowrap' }}>
                                {sDr > 0 ? `+${symbol} ${formatINR(sDr)}` : '-'}
                              </td>
                              <td style={{ padding: '7px 10px', textAlign: 'right', color: '#dc2626', fontWeight: '600', whiteSpace: 'nowrap' }}>
                                {sCr > 0 ? `-${symbol} ${formatINR(sCr)}` : '-'}
                              </td>
                              <td style={{ padding: '7px 10px', textAlign: 'right', color: '#94a3b8' }}>—</td>
                            </tr>
                          );
                        })}
                      </>
                    );
                  });
                })()}
              </tbody>
              {displayedGlEntries.length > 0 && (
                <tfoot>
                  <tr style={{ background: '#f8fafc', borderTop: '2px solid #94a3b8', fontWeight: '800', fontSize: '12px', color: '#0f172a' }}>
                    <td colSpan={5} style={{ padding: '9px 7px', textAlign: 'right' }}>
                      TOTAL ({statementResult.groups.length} Vouchers):
                    </td>
                    <td style={{ padding: '9px 7px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {symbol} {formatINR(effectiveGross)}
                    </td>
                    <td style={{ padding: '9px 7px', textAlign: 'right', whiteSpace: 'nowrap', color: '#0369a1' }}>
                      {symbol} {formatINR(effectiveTax)}
                    </td>
                    <td style={{ padding: '9px 7px', textAlign: 'right', whiteSpace: 'nowrap', color: '#b45309' }}>
                      {symbol} {formatINR(effectiveDeduction)}
                    </td>
                    <td style={{ padding: '9px 7px', textAlign: 'right', whiteSpace: 'nowrap', color: '#15803d' }}>
                      +{symbol} {formatINR(effectiveDebit)}
                    </td>
                    <td style={{ padding: '9px 7px', textAlign: 'right', whiteSpace: 'nowrap', color: '#dc2626' }}>
                      -{symbol} {formatINR(effectiveCredit)}
                    </td>
                    <td style={{ padding: '9px 8px', textAlign: 'right', whiteSpace: 'nowrap', color: effectiveClosing >= 0 ? '#15803d' : '#dc2626' }}>
                      {effectiveClosing >= 0 ? '+' : '-'}{symbol} {formatINR(effectiveClosing)} {effectiveClosing >= 0 ? 'Dr' : 'Cr'}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
