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
import { exportToCSV } from '../../utils/erpHelpers';
import { buildSalaryRequestLedgerRows, exactAccountMatch, formatSalaryGlParticulars, getStaffLedgerBalance, isEmployeeLedgerRow } from '../../utils/glHelpers';

interface AccountsTabProps {
  activeCompanyId?: number;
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
  const [periodPreset, setPeriodPreset] = useState<'ALL' | 'TODAY' | 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_YEAR' | 'FY_2026_27' | 'FY_2025_26'>('ALL');
  const [expandedVouchers, setExpandedVouchers] = useState<Record<string, boolean>>({});
  const [groupByVoucher, setGroupByVoucher] = useState<boolean>(true);
  const [allGlCache, setAllGlCache] = useState<GLEntryRow[]>(() =>
    glPartyFilter === 'all' && glAccountFilter === 'all' ? glEntries : []
  );
  const [workerMasterNames, setWorkerMasterNames] = useState<string[]>([]);
  const [staffPayrollMap, setStaffPayrollMap] = useState<Record<string, { net: number; count: number; info: string }>>({});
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
    const base = (import.meta as any).env?.VITE_API_URL || 'http://127.0.0.1:8000/api';
    Promise.allSettled([
      fetch(`${base}/production/workers/${q}`, { headers: hdrs }).then((r) => (r.ok ? r.json() : [])),
      fetch(`${base}/accounts/workers/${q}`, { headers: hdrs }).then((r) => (r.ok ? r.json() : [])),
      fetch(`${base}/accounts/employees/${q}`, { headers: hdrs }).then((r) => (r.ok ? r.json() : [])),
      fetch(`${base}/accounts/requests/${q}`, { headers: hdrs }).then((r) => {
        if (!r.ok) throw new Error(`Salary request list failed with HTTP ${r.status}.`);
        return r.json();
      }),
    ]).then((results) => {
      if (cancelled) return;
      const names = new Set<string>();
      for (const res of results.slice(0, 3)) {
        if (res.status !== 'fulfilled') continue;
        const arr = Array.isArray(res.value) ? res.value : Array.isArray(res.value?.results) ? res.value.results : [];
        for (const w of arr) {
          const n = String(w.name || w.worker_name || w.employee_name || w.full_name || '').trim();
          if (n) names.add(n);
        }
      }
      setWorkerMasterNames(Array.from(names));

      const requestResult = results[3];
      const requests = requestResult?.status === 'fulfilled'
        ? Array.isArray(requestResult.value)
          ? requestResult.value
          : Array.isArray(requestResult.value?.results)
            ? requestResult.value.results
            : []
        : [];
      const salaryRows = buildSalaryRequestLedgerRows(requests);
      const payrollMap: Record<string, { net: number; count: number; info: string }> = {};
      for (const row of salaryRows) {
        const key = String(row.party || '').trim().toLowerCase();
        if (!key) continue;
        const current = payrollMap[key] || { net: 0, count: 0, info: 'Employee Payroll & Advances' };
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
  const directoryEntries = useMemo(() => {
    const fallbackRows = staffGlRows.filter((fallback) => !directoryGl.some((entry) =>
      entry.voucher_no === fallback.voucher_no &&
      String(entry.party || '').trim().toLowerCase() === String(fallback.party || '').trim().toLowerCase() &&
      String(entry.account || '').trim().toLowerCase() === 'salaries payable',
    ));
    return [...directoryGl, ...fallbackRows];
  }, [directoryGl, staffGlRows]);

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

    const extraParties = Array.from(new Set([
      ...allPartyNames,
      ...Array.from(payWorkerNames),
      ...workerMasterNames,
      ...Object.keys(staffPayrollMap),
      ...Array.from(payMiscNames),
      ...directoryEntries.map((g) => g.party).filter((p): p is string => Boolean(p && p.trim() && p !== '-')),
    ]));

    for (const rawName of extraParties) {
      const name = rawName.trim();
      const lower = name.toLowerCase();
      if (seen.has(`P:${lower}`)) continue;
      seen.add(`P:${lower}`);

      const rows = directoryEntries.filter((g) => (g.party || '').trim().toLowerCase() === lower);
      const hint = rows.map((r) => `${r.party_type || ''} ${r.account || ''} ${r.voucher_type || ''} ${r.remarks || ''}`).join(' ').toLowerCase();
      const glNet = rows.reduce((sum, row) => sum + Number(row.debit || 0) - Number(row.credit || 0), 0);
      const staffNet = getStaffLedgerBalance(rows);
      const payStat = payNetMap.get(lower) || staffPayrollMap[lower];
      const txCount = rows.length > 0 ? rows.length : (payStat?.count || 0);
      const isDivisionParty =
        rows.some((row) => String(row.party_type || '').toLowerCase().includes('division')) ||
        lower === 'head office' ||
        lower === 'ho' ||
        lower.includes('division') ||
        lower.includes('branch') ||
        lower.includes('unit');
      const isWorker =
        !isDivisionParty && (
          payWorkerNames.has(name) ||
          workerMasterNames.some((worker) => worker.toLowerCase() === lower) ||
          Boolean(staffPayrollMap[lower]) ||
          rows.some(isEmployeeLedgerRow) ||
          hint.includes('salary') ||
          hint.includes('wages') ||
          hint.includes('worker') ||
          hint.includes('staff') ||
          hint.includes('employee')
        );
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
      } else if (isBankOrOffice) {
        const isBank = lower.includes('bank') || lower.includes('hdfc') || lower.includes('icici') || lower.includes('kotak') || lower.includes('sbi') || lower.includes('axis');
        const isBranch = lower.includes('head office') || lower === 'ho' || lower.includes('branch') || lower.includes('division') || lower.includes('unit');
        items.push({
          key: `BANKCAP:${name}`,
          name,
          underGroup: isBank ? 'Bank Accounts' : isBranch ? 'Branch / Division Account' : 'Capital Account (Partner)',
          folder: 'BANK_CAPITAL',
          badgeColor: '#6d28d9',
          badgeBg: '#ede9fe',
          filterType: 'PARTY',
          gstAndInfo: isBank ? 'Bank Book & Transfers' : isBranch ? 'Head Office / Inter-Division Transfers' : 'Partner Capital & Drawings',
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

    for (const acc of allAccounts) {
      const lower = acc.toLowerCase();
      if (seen.has(`A:${lower}`) || lower === 'debtors' || lower === 'creditors') continue;
      seen.add(`A:${lower}`);

      const rows = directoryEntries.filter((g) => (g.account || '').trim().toLowerCase() === lower);
      const net = rows.reduce((sum, r) => sum + Number(r.debit || 0) - Number(r.credit || 0), 0);

      const isBankOrCap = lower.includes('bank') || lower.includes('cash') || lower.includes('capital') || lower.includes('loan') || lower.includes('asset');
      let underGroup = 'Direct / Indirect Expenses';
      let info = 'Expense Ledger';
      if (lower.includes('sales')) { underGroup = 'Sales Accounts'; info = 'Revenue & Sales'; }
      else if (lower.includes('purchase')) { underGroup = 'Purchase Accounts'; info = 'Direct Purchases'; }
      else if (lower.includes('gst') || lower.includes('tds')) { underGroup = 'Duties & Taxes'; info = 'GST / Statutory Tax Ledger'; }
      else if (lower.includes('bank')) { underGroup = 'Bank Accounts'; info = 'Bank Book'; }
      else if (lower.includes('cash')) { underGroup = 'Cash-in-Hand'; info = 'Petty & Counter Cash'; }
      else if (lower.includes('capital')) { underGroup = 'Capital Account'; info = 'Owners & Partners Equity'; }
      else if (lower.includes('loan')) { underGroup = 'Loans (Liability)'; info = 'Secured / Unsecured Loans'; }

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
  }, [customers, suppliers, partyOutstanding, allPartyNames, directoryEntries, bankAccounts, payments, workerMasterNames, staffPayrollMap]);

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

  const combinedGlEntries = useMemo(() => [...glEntries, ...staffGlRows], [glEntries, staffGlRows]);
  const filteredRawEntries = useMemo(() => combinedGlEntries.filter((g) => {
    if (glAccountFilter && glAccountFilter !== 'all') {
      if (!exactAccountMatch(g.account || '', glAccountFilter)) return false;
    }
    if (glPartyFilter && glPartyFilter !== 'all') {
      if ((g.party || '').trim().toLowerCase() !== glPartyFilter.trim().toLowerCase()) return false;
    }
    const q = glSearchText.trim().toLowerCase();
    if (!q) return true;
    return `${g.posting_date} ${g.voucher_type} ${g.voucher_no} ${g.account} ${g.party || ''} ${g.remarks || ''}`.toLowerCase().includes(q);
  }), [combinedGlEntries, glAccountFilter, glPartyFilter, glSearchText]);

  const chronoEntries = useMemo(() => [...filteredRawEntries].sort(
    (a, b) => String(a.posting_date || '').localeCompare(String(b.posting_date || '')) || (Number(a.id || 0) - Number(b.id || 0))
  ), [filteredRawEntries]);

  const { displayedGlEntries, effectiveDebit, effectiveCredit, effectiveClosing, monthlySummary } = useMemo(() => {
    let calcDebit = 0;
    let calcCredit = 0;
    let calcRunning = 0;
    const monthMap = new Map<string, { month: string; plus: number; minus: number; count: number }>();

    const chronoWithBal = chronoEntries.map((row) => {
      const dr = Number(row.debit || 0);
      const cr = Number(row.credit || 0);
      calcDebit += dr;
      calcCredit += cr;
      calcRunning += (dr - cr);

      const ym = String(row.posting_date || '').slice(0, 7) || 'Unknown';
      const cur = monthMap.get(ym) || { month: ym, plus: 0, minus: 0, count: 0 };
      cur.plus += dr;
      cur.minus += cr;
      cur.count += 1;
      monthMap.set(ym, cur);

      return { ...row, balance: Number(calcRunning.toFixed(2)) };
    });

    return {
      displayedGlEntries: [...chronoWithBal].reverse(),
      effectiveDebit: glEntries.length > 0 ? calcDebit : totalDebit,
      effectiveCredit: glEntries.length > 0 ? calcCredit : totalCredit,
      effectiveClosing: glEntries.length > 0 ? calcRunning : closingBalance,
      monthlySummary: Array.from(monthMap.values()).sort((a, b) => b.month.localeCompare(a.month)),
    };
  }, [chronoEntries, glEntries.length, totalDebit, totalCredit, closingBalance]);

  const applyPeriodPreset = (val: typeof periodPreset) => {
    setPeriodPreset(val);
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    if (val === 'ALL') { setFromDate(''); setToDate(''); }
    else if (val === 'TODAY') { setFromDate(`${y}-${m}-${d}`); setToDate(`${y}-${m}-${d}`); }
    else if (val === 'THIS_MONTH') { setFromDate(`${y}-${m}-01`); setToDate(`${y}-${m}-${new Date(y, now.getMonth() + 1, 0).getDate()}`); }
    else if (val === 'LAST_MONTH') {
      const prev = new Date(y, now.getMonth() - 1, 1);
      const py = prev.getFullYear();
      const pm = String(prev.getMonth() + 1).padStart(2, '0');
      setFromDate(`${py}-${pm}-01`);
      setToDate(`${py}-${pm}-${new Date(py, prev.getMonth() + 1, 0).getDate()}`);
    } else if (val === 'THIS_YEAR') { setFromDate(`${y}-01-01`); setToDate(`${y}-12-31`); }
    else if (val === 'FY_2026_27') { setFromDate('2026-04-01'); setToDate('2027-03-31'); }
    else if (val === 'FY_2025_26') { setFromDate('2025-04-01'); setToDate('2026-03-31'); }
  };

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

          <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', overflow: 'hidden' }}>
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
                    const exportData = displayedGlEntries.map((r) => ({
                      Date: r.posting_date,
                      Voucher: `${r.voucher_type} #${r.voucher_no}`,
                      Account: r.account,
                      Party: r.party || '-',
                      [`Debit (${symbol})`]: r.debit,
                      [`Credit (${symbol})`]: r.credit,
                      [`Net Balance (${symbol})`]: r.balance,
                    }));
                    exportToCSV(exportData, `Ledger_${activeLedgerTitle.replace(/\s+/g, '_')}`);
                  }}
                  style={{ display: 'flex', alignItems: 'center', gap: '5px', background: '#10b981', color: '#fff', border: 'none', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '12px' }}
                >
                  <Download size={14} /> Export CSV
                </button>
                <button
                  onClick={() => setShowLedgerPrintModal(true)}
                  style={{ display: 'flex', alignItems: 'center', gap: '5px', background: '#0284c7', color: '#fff', border: 'none', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600', fontSize: '12px' }}
                >
                  <Printer size={14} /> Print Statement
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '600', color: '#475569' }}>From Date</label>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => { setPeriodPreset('ALL'); setFromDate(e.target.value); }}
                  style={{ width: '100%', padding: '7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '600', color: '#475569' }}>To Date</label>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => { setPeriodPreset('ALL'); setToDate(e.target.value); }}
                  style={{ width: '100%', padding: '7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '600', color: '#475569' }}>Search Voucher / Remarks</label>
                <input
                  type="text"
                  placeholder="Filter INV, PUR, PAY, GST, remarks..."
                  value={glSearchText}
                  onChange={(e) => setGlSearchText(e.target.value)}
                  style={{ width: '100%', padding: '7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', boxSizing: 'border-box' }}
                />
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '14px', marginBottom: '16px' }}>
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
            <table className="gl-fixed-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left', color: '#475569' }}>
                  <th style={{ padding: '10px 10px', width: '32px' }}></th>
                  <th style={{ padding: '10px 10px', width: '92px' }}>Date</th>
                  <th style={{ padding: '10px 10px', width: '145px' }}>Voucher</th>
                  <th style={{ padding: '10px 10px', width: '27%' }}>Particulars &amp; Net + Tax Breakdown</th>
                  <th style={{ padding: '10px 10px', width: '14%' }}>Party</th>
                  <th style={{ padding: '10px 10px', width: '14%', textAlign: 'right' }}>Debit (+) ({symbol})</th>
                  <th style={{ padding: '10px 10px', width: '14%', textAlign: 'right' }}>Credit (-) ({symbol})</th>
                  <th style={{ padding: '10px 10px', width: '15%', textAlign: 'right' }}>Balance ({symbol})</th>
                </tr>
              </thead>
              <tbody>
                {(() => {
                  if (displayedGlEntries.length === 0) {
                    return (
                      <tr>
                        <td colSpan={8} style={{ padding: '26px', textAlign: 'center', color: '#64748b' }}>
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
                      return (
                        <tr key={`${r.id || idx}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '9px 10px', color: '#94a3b8' }}>•</td>
                          <td style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>{r.posting_date}</td>
                          <td style={{ padding: '9px 10px' }}>
                            <button
                              type="button"
                              title="Click to open & edit voucher"
                              onClick={(event) => {
                                event.stopPropagation();
                                onNavigateToVoucher(String(r.voucher_no || ''), String(r.voucher_type || ''), r);
                              }}
                              style={{ border: '1px solid #bfdbfe', borderRadius: '999px', background: '#eff6ff', color: '#1d4ed8', padding: '3px 8px', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
                            >
                              {r.voucher_type} #{String(r.voucher_no || '').replace(/^#/, '')}
                            </button>
                          </td>
                          <td style={{ padding: '9px 10px' }}>{(() => { const { cleanRemarks, unitLabel } = formatGlRemarksAndUnit(r); return (<><div>{r.remarks ? `${r.account} — ${cleanRemarks}` : r.account}</div>{unitLabel && <span style={{ display: 'inline-block', marginTop: '3px', background: '#e0f2fe', color: '#0369a1', fontSize: '10.5px', fontWeight: '700', padding: '1px 7px', borderRadius: '999px' }}>Unit: {unitLabel}</span>}</>); })()}</td>
                          <td style={{ padding: '9px 10px' }}>{r.party || '-'}</td>
                          <td style={{ padding: '9px 10px', textAlign: 'right', color: '#15803d', fontWeight: '700' }}>
                            {dr > 0 ? `+${symbol} ${formatINR(dr)}` : '-'}
                          </td>
                          <td style={{ padding: '9px 10px', textAlign: 'right', color: '#dc2626', fontWeight: '700' }}>
                            {cr > 0 ? `-${symbol} ${formatINR(cr)}` : '-'}
                          </td>
                          <td style={{ padding: '9px 10px', textAlign: 'right', fontWeight: '800', color: bal >= 0 ? '#15803d' : '#dc2626' }}>
                            {bal >= 0 ? '+' : '-'}{symbol} {formatINR(bal)} {bal >= 0 ? 'Dr' : 'Cr'}
                          </td>
                        </tr>
                      );
                    });
                  }

                  const groups: {
                    vKey: string;
                    posting_date: string;
                    voucher_type: string;
                    voucher_no: string;
                    party: string;
                    rows: typeof displayedGlEntries;
                    primaryDr: number;
                    primaryCr: number;
                    netAmt: number;
                    taxAmt: number;
                    closingBal: number;
                    summaryText: string;
                  }[] = [];
                  const gMap = new Map<string, (typeof groups)[number]>();

                  for (const r of displayedGlEntries) {
                    const vKey = `${r.posting_date}|${r.voucher_type}|${r.voucher_no}|${r.party || ''}|${(r as any).division_name || (r as any).business_unit || r.id || ''}`;
                    let grp = gMap.get(vKey);
                    if (!grp) {
                      grp = {
                        vKey,
                        posting_date: r.posting_date,
                        voucher_type: r.voucher_type,
                        voucher_no: r.voucher_no,
                        party: r.party || '-',
                        rows: [],
                        primaryDr: 0,
                        primaryCr: 0,
                        netAmt: 0,
                        taxAmt: 0,
                        closingBal: Number(r.balance || 0),
                        summaryText: '',
                      };
                      gMap.set(vKey, grp);
                      groups.push(grp);
                    }
                    grp.rows.push(r);
                  }

                  const extractDocTax = (doc: any) => {
                    const total = Number(doc.grand_total ?? doc.total_amount ?? 0);
                    let net = Number(doc.net_total ?? doc.amount ?? doc.net_amount ?? 0);
                    let tax = Number(doc.tax_amount ?? 0);
                    if (net <= 0 && total > 0 && tax > 0) net = Number((total - tax).toFixed(2));
                    if (tax <= 0 && total > 0 && net > 0) tax = Number((total - net).toFixed(2));
                    return { net, tax, total };
                  };

                  const salesTaxMap = new Map<string, { net: number; tax: number; total: number }>();
                  const salesFallbackMap = new Map<string, { net: number; tax: number; total: number }>();
                  invoices.forEach((inv) => {
                    const parsed = extractDocTax(inv);
                    const k = String(inv.invoice_number || '').replace(/^#/, '').trim().toLowerCase();
                    if (k) salesTaxMap.set(k, parsed);
                    const fb = `${String(inv.customer_name || '').trim().toLowerCase()}|${inv.posting_date}|${parsed.total.toFixed(2)}`;
                    salesFallbackMap.set(fb, parsed);
                  });

                  const purchTaxMap = new Map<string, { net: number; tax: number; total: number }>();
                  const purchFallbackMap = new Map<string, { net: number; tax: number; total: number }>();
                  purchases.forEach((pur) => {
                    const parsed = extractDocTax(pur);
                    const k = String(pur.bill_number || '').replace(/^#/, '').trim().toLowerCase();
                    if (k) purchTaxMap.set(k, parsed);
                    const fb = `${String(pur.supplier_name || '').trim().toLowerCase()}|${pur.posting_date}|${parsed.total.toFixed(2)}`;
                    purchFallbackMap.set(fb, parsed);
                  });

                  for (const grp of groups) {
                    const partyLine = grp.rows.find((x) => ['debtors', 'creditors'].includes((x.account || '').toLowerCase()));
                    const gstLine = grp.rows.find((x) => (x.account || '').toLowerCase().includes('gst'));
                    const baseLine = grp.rows.find((x) => ['sales income', 'purchases'].includes((x.account || '').toLowerCase()));
                    let taxVal = gstLine ? (Number(gstLine.debit || 0) + Number(gstLine.credit || 0)) : 0;
                    let netVal = baseLine ? (Number(baseLine.debit || 0) + Number(baseLine.credit || 0)) : 0;

                    const vNoKey = String(grp.voucher_no || '').replace(/^#/, '').trim().toLowerCase();
                    const vTypeLower = String(grp.voucher_type || '').toLowerCase();
                    const amtForFb = Number(grp.rows.reduce((s, x) => s + Number(x.debit || 0) + Number(x.credit || 0), 0)).toFixed(2);
                    const fbKey = `${String(grp.party || '').trim().toLowerCase()}|${grp.posting_date}|${amtForFb}`;
                    const matchedDoc = vTypeLower.includes('sales')
                      ? (salesTaxMap.get(vNoKey) || salesFallbackMap.get(fbKey))
                      : vTypeLower.includes('purchase')
                        ? (purchTaxMap.get(vNoKey) || purchFallbackMap.get(fbKey))
                        : (salesTaxMap.get(vNoKey) || purchTaxMap.get(vNoKey) || salesFallbackMap.get(fbKey) || purchFallbackMap.get(fbKey));

                    const rowGross = grp.primaryDr > 0 ? grp.primaryDr : grp.primaryCr;
                    if ((taxVal <= 0 || netVal <= 0) && matchedDoc && (matchedDoc.total <= 0 || Math.abs(matchedDoc.total - rowGross) < 1)) {
                      if (matchedDoc.net > 0 && matchedDoc.tax > 0) {
                        netVal = matchedDoc.net;
                        taxVal = matchedDoc.tax;
                      } else if (matchedDoc.total > 0) {
                        // Fallback when only grand_total is present on invoice doc
                        const gross = matchedDoc.total;
                        netVal = Number((gross / 1.18).toFixed(2));
                        taxVal = Number((gross - netVal).toFixed(2));
                      }
                    }

                    // Secondary match by invoice_number substring inside voucher_no or remarks
                    if ((taxVal <= 0 || netVal <= 0) && (vTypeLower.includes('sales') || vTypeLower.includes('purchase') || vTypeLower.includes('note'))) {
                      const rawStr = `${grp.voucher_no} ${grp.rows[0]?.remarks || ''}`.toLowerCase();
                      const pool = vTypeLower.includes('purchase') ? Array.from(purchTaxMap.entries()) : Array.from(salesTaxMap.entries());
                      const subMatch = pool.find(([docNo]) => docNo.length >= 3 && rawStr.includes(docNo));
                      if (subMatch && subMatch[1].total > 0) {
                        const d = subMatch[1];
                        netVal = d.net > 0 ? d.net : Number((d.total / 1.18).toFixed(2));
                        taxVal = d.tax > 0 ? d.tax : Number((d.total - netVal).toFixed(2));
                      }
                    }
                    grp.taxAmt = taxVal;
                    grp.netAmt = netVal;

                    const salaryPayableLine = grp.rows.find(
                      (x) => String(x.account || '').trim().toLowerCase() === 'salaries payable'
                    );
                    if (salaryPayableLine) {
                      grp.primaryDr = Number(salaryPayableLine.debit || 0);
                      grp.primaryCr = Number(salaryPayableLine.credit || 0);
                      grp.summaryText = `${salaryPayableLine.account} — ${formatSalaryGlParticulars(salaryPayableLine)}`;
                    } else if (partyLine && grp.rows.length > 1) {
                      grp.primaryDr = Number(partyLine.debit || 0);
                      grp.primaryCr = Number(partyLine.credit || 0);
                      grp.summaryText = partyLine.remarks || `${grp.voucher_type} #${grp.voucher_no}`;
                    } else {
                      grp.primaryDr = grp.rows.reduce((s, x) => s + Number(x.debit || 0), 0);
                      grp.primaryCr = grp.rows.reduce((s, x) => s + Number(x.credit || 0), 0);
                      const firstRem = grp.rows.find((x) => x.remarks)?.remarks || grp.rows[0]?.account || '';
                      grp.summaryText = grp.rows.length > 1 ? `${firstRem} (${grp.rows.length} lines)` : firstRem;
                    }

                    // Guaranteed fallback for Sales/Purchase/Credit/Debit vouchers when backend only returns Debtors/Creditors line
                    if ((netVal <= 0 || taxVal <= 0) && (vTypeLower.includes('sales') || vTypeLower.includes('purchase') || vTypeLower.includes('note'))) {
                      const grossAmt = grp.primaryDr > 0 ? grp.primaryDr : grp.primaryCr;
                      if (grossAmt > 0) {
                        netVal = Number((grossAmt / 1.18).toFixed(2));
                        taxVal = Number((grossAmt - netVal).toFixed(2));
                        grp.netAmt = netVal;
                        grp.taxAmt = taxVal;
                      }
                    }

                    if (grp.rows.length === 1 && netVal > 0 && taxVal > 0) {
                      const isSale = grp.primaryDr > 0;
                      grp.rows = [
                        ...grp.rows,
                        {
                          ...grp.rows[0],
                          account: vTypeLower.includes('credit note') ? 'Sales Return (Taxable)' : vTypeLower.includes('debit note') ? 'Purchase Return (Taxable)' : isSale ? 'Sales Income (Taxable)' : 'Purchases (Taxable)',
                          remarks: 'Net Taxable Value',
                          debit: isSale ? netVal : 0,
                          credit: isSale ? 0 : netVal,
                        },
                        {
                          ...grp.rows[0],
                          account: (vTypeLower.includes('credit note') || isSale) ? 'Output GST' : 'Input GST',
                          remarks: 'GST Amount',
                          debit: isSale ? taxVal : 0,
                          credit: isSale ? 0 : taxVal,
                        },
                      ];
                    }
                  }

                  return groups.map((grp) => {
                    const isOpen = Boolean(expandedVouchers[grp.vKey]);
                    const hasMultiple = grp.rows.length > 1;
                    const isPartyGrossRow = grp.rows.some((x) => ['debtors', 'creditors'].includes((x.account || '').trim().toLowerCase()));
                    const hasTaxSplit = isPartyGrossRow && grp.taxAmt > 0 && grp.netAmt > 0;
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
                          <td style={{ padding: '10px 10px', fontWeight: '800', color: '#0f766e' }}>
                            {hasMultiple ? (isOpen ? '▼' : '▶') : '•'}
                          </td>
                          <td style={{ padding: '10px 10px', whiteSpace: 'nowrap', fontWeight: '600' }}>{grp.posting_date}</td>
                          <td style={{ padding: '10px 10px' }}>
                            <button
                              type="button"
                              title="Click to open & edit voucher"
                              onClick={(event) => {
                                event.stopPropagation();
                                onNavigateToVoucher(String(grp.voucher_no || ''), String(grp.voucher_type || ''), grp.rows[0]);
                              }}
                              style={{ border: '1px solid #bfdbfe', borderRadius: '999px', background: '#eff6ff', color: '#1d4ed8', padding: '3px 8px', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
                            >
                              {grp.voucher_type} #{String(grp.voucher_no || '').replace(/^#/, '')}
                            </button>
                          </td>
                          <td style={{ padding: '10px 10px', color: '#334155' }}>
                            {(() => { const salaryLine = grp.rows.find((row) => String(row.account || '').trim().toLowerCase() === 'salaries payable'); const summaryRow = salaryLine || grp.rows[0]; const { cleanRemarks, unitLabel } = formatGlRemarksAndUnit({ ...summaryRow, remarks: grp.summaryText }); return (<><div style={{ fontWeight: '600' }}>{cleanRemarks}</div>{unitLabel && <span style={{ display: 'inline-block', marginTop: '3px', background: '#e0f2fe', color: '#0369a1', fontSize: '10.5px', fontWeight: '700', padding: '1px 7px', borderRadius: '999px' }}>Unit: {unitLabel}</span>}</>); })()}
                            {hasTaxSplit && (
                              <div style={{ fontSize: '11px', color: '#0369a1', fontWeight: '700', marginTop: '2px' }}>
                                Net {symbol}{formatINR(grp.netAmt)} + GST {symbol}{formatINR(grp.taxAmt)} = {symbol}{formatINR(grp.netAmt + grp.taxAmt)}
                              </div>
                            )}
                          </td>
                          <td style={{ padding: '10px 10px', fontWeight: '600' }}>{grp.party}</td>
                          <td style={{ padding: '10px 10px', textAlign: 'right', color: '#15803d', fontWeight: '700' }}>
                            {grp.primaryDr > 0 ? (
                              <>
                                <div>+{symbol} {formatINR(grp.primaryDr)}</div>
                                {hasTaxSplit && (
                                  <div style={{ fontSize: '10.5px', color: '#64748b', fontWeight: '600' }}>
                                    Net {formatINR(grp.netAmt)} + Tax {formatINR(grp.taxAmt)}
                                  </div>
                                )}
                              </>
                            ) : '-'}
                          </td>
                          <td style={{ padding: '10px 10px', textAlign: 'right', color: '#dc2626', fontWeight: '700' }}>
                            {grp.primaryCr > 0 ? (
                              <>
                                <div>-{symbol} {formatINR(grp.primaryCr)}</div>
                                {hasTaxSplit && (
                                  <div style={{ fontSize: '10.5px', color: '#64748b', fontWeight: '600' }}>
                                    Net {formatINR(grp.netAmt)} + Tax {formatINR(grp.taxAmt)}
                                  </div>
                                )}
                              </>
                            ) : '-'}
                          </td>
                          <td style={{ padding: '10px 10px', textAlign: 'right', fontWeight: '800', color: grp.closingBal >= 0 ? '#15803d' : '#dc2626' }}>
                            {grp.closingBal >= 0 ? '+' : '-'}{symbol} {formatINR(grp.closingBal)} {grp.closingBal >= 0 ? 'Dr' : 'Cr'}
                          </td>
                        </tr>
                        {isOpen && grp.rows.map((sub, sIdx) => {
                          const sDr = Number(sub.debit || 0);
                          const sCr = Number(sub.credit || 0);
                          return (
                            <tr key={`${grp.vKey}_sub_${sIdx}`} style={{ background: '#f8fafc', borderBottom: '1px solid #f1f5f9', fontSize: '12px', color: '#475569' }}>
                              <td style={{ padding: '7px 10px' }}></td>
                              <td style={{ padding: '7px 10px' }}>↳ Split</td>
                              <td style={{ padding: '7px 10px', fontWeight: '600' }}>{sub.account}</td>
                              <td style={{ padding: '7px 10px' }}>{sub.remarks || '-'}</td>
                              <td style={{ padding: '7px 10px' }}>{sub.party || '-'}</td>
                              <td style={{ padding: '7px 10px', textAlign: 'right', color: '#15803d', fontWeight: '600' }}>
                                {sDr > 0 ? `+${symbol} ${formatINR(sDr)}` : '-'}
                              </td>
                              <td style={{ padding: '7px 10px', textAlign: 'right', color: '#dc2626', fontWeight: '600' }}>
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
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
