import { printSlipsA4ThreePerPage, numberToIndianRupeesWords } from "../../utils/slipPrintHelper";
import { formatTreasurySplit } from '../../utils/glHelpers';
import { enqueueOfflineVoucher, isNetworkFailure } from '../../db/offlineSyncEngine';
import React, { useState, useEffect, useCallback } from 'react';
import {
  Wallet, ArrowUpCircle, ArrowDownCircle, Send, CheckCircle, XCircle,
  Plus, Users, Printer, Landmark, Edit3
} from 'lucide-react';
import { API_BASE, getErrorMessage } from '../../utils/erpHelpers';
import type { VoucherNavigationRequest } from '../../types/erp';

interface UnitOperationsTabProps {
  activeCompany: any;
  businessUnits: any[];
  activeUnitId: string;
  user: any;
  onRefreshGlobal?: () => void;
  bankAccounts?: any[];
  voucherNavigation?: VoucherNavigationRequest | null;
  onVoucherNavigationHandled?: (eventId: number) => void;
}

interface PayrollRegionPreset {
  id: string;
  label: string;
  ded1Label: string;
  ded1Pct: number;
  ded2Label: string;
  ded2Fixed: number;
  ded2Threshold: number;
  ded3Label: string;
  ded3Pct: number;
  ded3Ceiling: number;
  vacationPayPct: number;
}

const PAYROLL_REGIONS: PayrollRegionPreset[] = [
  { id: 'IN_GJ', label: 'India - Gujarat (PF, ESI, Gujarat PT)', ded1Label: 'PF', ded1Pct: 12, ded2Label: 'PT', ded2Fixed: 200, ded2Threshold: 12000, ded3Label: 'ESI', ded3Pct: 0.75, ded3Ceiling: 21000, vacationPayPct: 0 },
  { id: 'IN_MH', label: 'India - Maharashtra (PF, ESI, MH PT)', ded1Label: 'PF', ded1Pct: 12, ded2Label: 'PT', ded2Fixed: 200, ded2Threshold: 10000, ded3Label: 'ESI', ded3Pct: 0.75, ded3Ceiling: 21000, vacationPayPct: 0 },
  { id: 'IN_OTHER', label: 'India - Karnataka / TN / Other States', ded1Label: 'PF', ded1Pct: 12, ded2Label: 'PT', ded2Fixed: 200, ded2Threshold: 15000, ded3Label: 'ESI', ded3Pct: 0.75, ded3Ceiling: 21000, vacationPayPct: 0 },
  { id: 'CA_ON', label: 'Canada - Ontario (CPP, EI, Fed/ON Tax, 4% Vac)', ded1Label: 'CPP', ded1Pct: 5.95, ded2Label: 'Income Tax', ded2Fixed: 0, ded2Threshold: 0, ded3Label: 'EI', ded3Pct: 1.66, ded3Ceiling: 0, vacationPayPct: 4 },
  { id: 'CA_BC', label: 'Canada - BC / Alberta / Other Provinces', ded1Label: 'CPP', ded1Pct: 5.95, ded2Label: 'Income Tax', ded2Fixed: 0, ded2Threshold: 0, ded3Label: 'EI', ded3Pct: 1.66, ded3Ceiling: 0, vacationPayPct: 4 },
  { id: 'CUSTOM', label: 'Custom / Global / Tax-Free (UAE, USA, Any)', ded1Label: 'Tax / Social 1', ded1Pct: 0, ded2Label: 'Local Tax 2', ded2Fixed: 0, ded2Threshold: 0, ded3Label: 'Insurance / Ded 3', ded3Pct: 0, ded3Ceiling: 0, vacationPayPct: 0 },
];

const EXPENSE_CATEGORIES = [
  'Worker / Staff Salary Advance',
  'Machine Maintenance & Spare Parts',
  'Electricity, Gas & Utility Bills',
  'Transport, Freight & Loading',
  'Tea, Snacks & Office Welfare',
  'Stationery, Printing & Internet',
  'Factory Consumables & Tools',
  'Petty Cash Credit Top-Up Request',
  'Other Operating Expense',
];

export const UnitOperationsTab: React.FC<UnitOperationsTabProps> = ({
  activeCompany,
  businessUnits,
  activeUnitId,
  user,
  onRefreshGlobal,
  bankAccounts: propBanks = [],
  voucherNavigation,
  onVoucherNavigationHandled,
}) => {
  const [pettyData, setPettyData] = useState<{ transactions: any[]; unit_balances: any[]; total_balance: number }>({
    transactions: [],
    unit_balances: [],
    total_balance: 0,
  });
  const [requests, setRequests] = useState<any[]>([]);
  const [banks, setBanks] = useState<any[]>(propBanks);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [ledgerFilter, setLedgerFilter] = useState<'ALL' | 'PLUS' | 'MINUS'>('ALL');
  const [ledgerMonthFilter, setLedgerMonthFilter] = useState<string>('ALL');
  const [ledgerSearch, setLedgerSearch] = useState<string>('');

  const symbol = activeCompany?.currency_symbol || '₹';
  const activeUnit = businessUnits.find((u) => String(u.id) === String(activeUnitId));
  const isHOorAll = activeUnitId === 'all' || activeUnit?.unit_type === 'HO';

  const allUnitsList = businessUnits;
  const divisionUnits = businessUnits.filter((u) => u.unit_type !== 'HO');
  const getDefaultUnitId = (preferNonHO = false) => {
    if (preferNonHO) {
      if (activeUnitId !== 'all' && activeUnit?.unit_type !== 'HO') return String(activeUnitId);
      return String(divisionUnits[0]?.id || businessUnits[0]?.id || '');
    }
    if (activeUnitId !== 'all' && activeUnit) return String(activeUnit.id);
    const hoUnit = businessUnits.find((u) => u.unit_type === 'HO');
    return String(hoUnit?.id || businessUnits[0]?.id || '');
  };
  const matchesUnitBank = (bank: any, unitId: unknown) => {
    const unitObj = businessUnits.find((u) => String(u.id) === String(unitId || ''));
    if (String(bank?.unit_id || '') === String(unitId || '')) return true;
    return Boolean(unitObj?.unit_type === 'HO' && !bank?.unit_id);
  };

  const formatBankLabel = (bk: any) => {
    const unitTag = bk.unit_name ? ` [${bk.unit_name}]` : ' [Head Office]';
    const numTag = bk.account_number ? ` ••••${String(bk.account_number).slice(-4)}` : '';
    return `${bk.account_name}${numTag}${unitTag}`;
  };

  const visibleBanks = isHOorAll
    ? banks
    : banks.filter((bk: any) => String(bk.unit_id || '') === String(activeUnitId));

  // --- Modal 1: Salary & Wages Sheet ---
  const [showSalaryModal, setShowSalaryModal] = useState(false);
  const [editingSalaryReqId, setEditingSalaryReqId] = useState<number | null>(null);
  const [editingSalaryReqNo, setEditingSalaryReqNo] = useState<string>('');
  const [salUnitId, setSalUnitId] = useState<string>('');
  const [salTitle, setSalTitle] = useState('');
  const [salDetails, setSalDetails] = useState('');

  const detectDefaultRegion = () => {
    const c = String(activeCompany?.country || '').toLowerCase();
    const s = String(activeCompany?.state || '').toLowerCase();
    if (c.includes('canada') || s.includes('ontario') || s.includes('british columbia') || s.includes('alberta')) {
      return s.includes('british') || s.includes('alberta') ? 'CA_BC' : 'CA_ON';
    }
    if (s.includes('maharashtra')) return 'IN_MH';
    if (s.includes('karnataka') || s.includes('tamil')) return 'IN_OTHER';
    if (c && !c.includes('india')) return 'CUSTOM';
    return 'IN_GJ';
  };

  const [payrollRegionId, setPayrollRegionId] = useState<string>(() => detectDefaultRegion());
  const [ded1Label, setDed1Label] = useState<string>('PF');
  const [pfPercent, setPfPercent] = useState<string>('12');
  const [ded2Label, setDed2Label] = useState<string>('PT');
  const [ptTaxPercent, setPtTaxPercent] = useState<string>('0');
  const [ded3Label, setDed3Label] = useState<string>('ESI');
  const [esiPercent, setEsiPercent] = useState<string>('0.75');
  const [esiCeiling, setEsiCeiling] = useState<string>('21000');
  const [autoPtGujarat, setAutoPtGujarat] = useState<boolean>(true);
  const [ptFixedAmount, setPtFixedAmount] = useState<string>('200');
  const [ptMinGross, setPtMinGross] = useState<string>('12000');
  const [vacationPayPct, setVacationPayPct] = useState<string>('0');

  const [unitWorkers, setUnitWorkers] = useState<Array<{
    worker_name: string;
    salary_type: 'MONTHLY' | 'DAILY' | 'HOURLY';
    daily_rate: number;
    gross_amount: number;
    payout_mode: 'BANK' | 'UPI' | 'CASH';
    account_details: string;
    pending_advance: number;
  }>>([]);

  const fetchUnitWorkers = async (unitIdToLoad: string) => {
    if (!activeCompany?.id) return;
    try {
      const q = unitIdToLoad ? `&unit_id=${encodeURIComponent(unitIdToLoad)}` : '';
      const res = await fetch(`${API_BASE}/accounts/unit-workers/?company_id=${activeCompany.id}${q}`);
      if (res.ok) {
        const d = await res.json();
        setUnitWorkers(Array.isArray(d.workers) ? d.workers : []);
      }
    } catch {}
  };

  const [salaryRows, setSalaryRows] = useState<Array<{
    is_new_worker: boolean;
    worker_name: string;
    salary_type: 'MONTHLY' | 'DAILY' | 'HOURLY';
    working_days: string;
    daily_rate: string;
    gross_amount: string;
    vacation_pay: string;
    pf: string;
    pt: string;
    esi: string;
    advance_deduction: string;
    pending_advance: number;
    other_deductions: string;
    payout_mode: 'BANK' | 'UPI' | 'CASH';
    account_details: string;
  }>>([
    { is_new_worker: false, worker_name: '', salary_type: 'MONTHLY', working_days: '', daily_rate: '', gross_amount: '', vacation_pay: '0', pf: '', pt: '', esi: '', advance_deduction: '0', pending_advance: 0, other_deductions: '', payout_mode: 'BANK', account_details: '' },
  ]);

  const computeRowBaseGross = (row: typeof salaryRows[0]) =>
    row.salary_type === 'DAILY' || row.salary_type === 'HOURLY'
      ? Number(row.working_days || 0) * Number(row.daily_rate || 0)
      : Number(row.gross_amount || 0);

  const applyStatutoryDeductions = (
    row: typeof salaryRows[0],
    pfPct = Number(pfPercent || 0),
    esiPct = Number(esiPercent || 0),
    esiLimit = Number(esiCeiling || 0),
    usePt = autoPtGujarat,
    taxPct = Number(ptTaxPercent || 0),
    vacPct = Number(vacationPayPct || 0),
    fixedPt = Number(ptFixedAmount || 0),
    ptThresh = Number(ptMinGross || 0)
  ) => {
    const baseGross = computeRowBaseGross(row);
    if (baseGross <= 0) {
      return { ...row, vacation_pay: '0', pf: '', pt: '', esi: '' };
    }
    const vacPay = vacPct > 0 ? Number(((baseGross * vacPct) / 100).toFixed(2)) : 0;
    const totalGross = baseGross + vacPay;

    const calcPf = pfPct > 0 ? Number(((totalGross * pfPct) / 100).toFixed(2)) : 0;
    const withinCeiling = esiLimit <= 0 || totalGross <= esiLimit;
    const calcEsi = esiPct > 0 && withinCeiling ? Number(((totalGross * esiPct) / 100).toFixed(2)) : 0;
    const calcPt = taxPct > 0
      ? Number(((totalGross * taxPct) / 100).toFixed(2))
      : (usePt && totalGross > ptThresh ? fixedPt : 0);

    return {
      ...row,
      vacation_pay: vacPay ? String(vacPay) : '0',
      pf: calcPf ? String(calcPf) : '0',
      pt: calcPt ? String(calcPt) : '0',
      esi: calcEsi ? String(calcEsi) : '0',
    };
  };

  const handleSelectPayrollRegion = (regionId: string) => {
    setPayrollRegionId(regionId);
    const preset = PAYROLL_REGIONS.find((p) => p.id === regionId) || PAYROLL_REGIONS[0];
    setDed1Label(preset.ded1Label);
    setPfPercent(String(preset.ded1Pct));
    setDed2Label(preset.ded2Label);
    setPtFixedAmount(String(preset.ded2Fixed));
    setPtMinGross(String(preset.ded2Threshold));
    const defaultTaxPct = regionId.startsWith('CA_') ? 8 : 0;
    setPtTaxPercent(String(defaultTaxPct));
    setAutoPtGujarat(preset.ded2Fixed > 0);
    setDed3Label(preset.ded3Label);
    setEsiPercent(String(preset.ded3Pct));
    setEsiCeiling(String(preset.ded3Ceiling));
    setVacationPayPct(String(preset.vacationPayPct));
    setSalaryRows((prev) =>
      prev.map((r) =>
        applyStatutoryDeductions(
          r,
          preset.ded1Pct,
          preset.ded3Pct,
          preset.ded3Ceiling,
          preset.ded2Fixed > 0,
          defaultTaxPct,
          preset.vacationPayPct,
          preset.ded2Fixed,
          preset.ded2Threshold
        )
      )
    );
  };

  // --- Modal 2: Expense / Worker Advance / Top-Up ---
  const [showExpenseModal, setShowExpenseModal] = useState(false);
  const [expCategory, setExpCategory] = useState<string>(EXPENSE_CATEGORIES[0]);
  const [expMode, setExpMode] = useState<'COUNTER_RECEIPT' | 'UNIT_BANK_DIRECT' | 'HO_REQUEST'>('COUNTER_RECEIPT');
  const [expUnitId, setExpUnitId] = useState<string>('');
  const [expBankId, setExpBankId] = useState<string>('');
  const [expDate, setExpDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [expPayee, setExpPayee] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expNotes, setExpNotes] = useState('');
  const [expPaymentMode, setExpPaymentMode] = useState<'CASH' | 'CHEQUE' | 'ONLINE' | 'UPI'>('CASH');

  // --- Modal 3: Cash & Bank Transfer ---
  const [showCashBankModal, setShowCashBankModal] = useState(false);
  const [cbAction, setCbAction] = useState<'BANK_WITHDRAWAL' | 'CASH_DEPOSIT' | 'HO_ALLOCATION' | 'BANK_TO_BANK'>('BANK_WITHDRAWAL');
  const [cbUnitId, setCbUnitId] = useState<string>('');
  const [cbFromBankId, setCbFromBankId] = useState<string>('');
  const [cbToBankId, setCbToBankId] = useState<string>('');
  const [cbDate, setCbDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [cbAmount, setCbAmount] = useState('');
  const [cbRemarks, setCbRemarks] = useState('');

  // --- Modal 4: Scrap Cash (+) ---
  const [showScrapModal, setShowScrapModal] = useState(false);
  const [scrapUnitId, setScrapUnitId] = useState<string>('');
  const [scrapDate, setScrapDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [scrapBuyer, setScrapBuyer] = useState('');
  const [scrapAmount, setScrapAmount] = useState('');
  const [scrapDesc, setScrapDesc] = useState('');

  // --- HO Resolve Controls & A4 Slip Printing ---
  const [resolveModes, setResolveModes] = useState<Record<number, { mode: 'FUND_UNIT_BANK' | 'BANK' | 'CASH'; bankId: string; salaryBankId?: string }>>({});
  const [printSlips, setPrintSlips] = useState<any[]>([]);
  const [printHeaderTitle, setPrintHeaderTitle] = useState('Voucher / Pay Slip');
  const [printLayout, setPrintLayout] = useState<'THREE_PART_A4' | 'ORIG_DUP_HALF' | 'BULK_3_PER_A4'>('THREE_PART_A4');

  const loadAll = useCallback(async () => {
    if (!activeCompany?.id) return;
    try {
      const [pRes, rRes, bRes] = await Promise.all([
        fetch(`${API_BASE}/accounts/petty-cash/?company_id=${activeCompany.id}`),
        fetch(`${API_BASE}/accounts/requests/?company_id=${activeCompany.id}`),
        fetch(`${API_BASE}/accounts/bank-accounts/?company_id=${activeCompany.id}`),
      ]);
      if (pRes.ok) setPettyData(await pRes.json());
      if (rRes.ok) setRequests(await rRes.json());
      if (bRes.ok) {
        const bData = await bRes.json();
        setBanks(Array.isArray(bData) ? bData : bData.accounts || []);
      }
    } catch (e) {
      setErr(getErrorMessage(e));
    }
  }, [activeCompany?.id, activeUnitId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, activeUnitId]);

  // --- Handlers ---
  const openSalaryModal = () => {
    setErr('');
    setMsg('');
    setEditingSalaryReqId(null);
    setEditingSalaryReqNo('');
    const targetUnit = getDefaultUnitId();
    setSalUnitId(targetUnit);
    setSalTitle('');
    setSalDetails('');
    handleSelectPayrollRegion(detectDefaultRegion());
    setSalaryRows([{ is_new_worker: false, worker_name: '', salary_type: 'MONTHLY', working_days: '', daily_rate: '', gross_amount: '', vacation_pay: '0', pf: '', pt: '', esi: '', advance_deduction: '0', pending_advance: 0, other_deductions: '', payout_mode: 'BANK', account_details: '' }]);
    void fetchUnitWorkers(targetUnit);
    setShowSalaryModal(true);
  };

  const openEditSalaryModal = (req: any) => {
    setErr('');
    setMsg('');
    setEditingSalaryReqId(req.id);
    setEditingSalaryReqNo(req.request_no || '');
    const targetUnit = String(req.from_unit_id || getDefaultUnitId());
    setSalUnitId(targetUnit);
    setSalTitle(req.title || '');
    setSalDetails(req.details || '');
    void fetchUnitWorkers(targetUnit);
    const items = Array.isArray(req.line_items) && req.line_items.length > 0
      ? req.line_items.map((li: any) => {
          const sType = String(li.salary_type || 'MONTHLY').toUpperCase();
          return {
            is_new_worker: false,
            worker_name: String(li.worker_name || li.item_name || ''),
            salary_type: (sType === 'DAILY' || sType === 'HOURLY' ? sType : 'MONTHLY') as 'MONTHLY' | 'DAILY' | 'HOURLY',
            working_days: li.working_days ? String(li.working_days) : '',
            daily_rate: li.daily_rate ? String(li.daily_rate) : '',
            gross_amount: li.gross_amount ? String(li.gross_amount) : (li.amount ? String(li.amount) : ''),
            vacation_pay: li.vacation_pay !== undefined ? String(li.vacation_pay) : '0',
            pf: li.pf !== undefined ? String(li.pf) : '0',
            pt: li.pt !== undefined ? String(li.pt) : '0',
            esi: li.esi !== undefined ? String(li.esi) : '0',
            advance_deduction: li.advance_deduction !== undefined ? String(li.advance_deduction) : '0',
            pending_advance: Number(li.pending_advance || li.advance_deduction || 0),
            other_deductions: li.other_deductions !== undefined ? String(li.other_deductions) : '0',
            payout_mode: (['BANK', 'UPI', 'CASH'].includes(String(li.payout_mode || '').toUpperCase())
              ? String(li.payout_mode).toUpperCase()
              : 'BANK') as 'BANK' | 'UPI' | 'CASH',
            account_details: String(li.account_details || ''),
          };
        })
      : [{ is_new_worker: false, worker_name: '', salary_type: 'MONTHLY' as const, working_days: '', daily_rate: '', gross_amount: '', vacation_pay: '0', pf: '', pt: '', esi: '', advance_deduction: '0', pending_advance: 0, other_deductions: '', payout_mode: 'BANK' as const, account_details: '' }];
    setSalaryRows(items);
    setShowSalaryModal(true);
  };

  useEffect(() => {
    if (!voucherNavigation || !/^REQ-/i.test(voucherNavigation.voucherNo)) return;
    const target = voucherNavigation.voucherNo.trim().toLowerCase();
    const request = requests.find(
      (item) => String(item.request_no || '').trim().toLowerCase() === target
    );
    if (!request) return;
    setSearchTerm(request.request_no);
    if (request.request_type === 'SALARY' && request.status === 'OPEN') {
      openEditSalaryModal(request);
    }
    onVoucherNavigationHandled?.(voucherNavigation.eventId);
  }, [voucherNavigation, requests, openEditSalaryModal, onVoucherNavigationHandled]);

  const submitSalarySheet = async (payDirectFromUnitBank: boolean) => {
    setErr('');
    try {
      const cleanRows = salaryRows
        .filter((r) => r.worker_name.trim())
        .map((r) => {
          const workingDays = Number(r.working_days || 0);
          const dailyRate = Number(r.daily_rate || 0);
          const baseGross = r.salary_type === 'DAILY' || r.salary_type === 'HOURLY'
            ? workingDays * dailyRate
            : Number(r.gross_amount || 0);
          const vacationPay = Number(r.vacation_pay || 0);
          const grossAmount = baseGross + vacationPay;
          const pf = Number(r.pf || 0);
          const pt = Number(r.pt || 0);
          const esi = Number(r.esi || 0);
          const advanceDeduction = Number(r.advance_deduction || 0);
          const otherDeductions = Number(r.other_deductions || 0);
          const netAmount = Math.max(0, grossAmount - pf - pt - esi - advanceDeduction - otherDeductions);
          const modeLabel = r.payout_mode === 'CASH' ? 'Cash' : r.payout_mode === 'UPI' ? 'UPI' : 'Bank Transfer';
          const acctTrim = r.account_details.trim();
          const workNote = r.salary_type === 'HOURLY'
            ? `Hourly Wages (${workingDays} hrs x ${symbol}${dailyRate.toFixed(2)})`
            : r.salary_type === 'DAILY'
            ? `Per-Day Wages (${workingDays} days x ${symbol}${dailyRate.toFixed(2)})`
            : 'Monthly Salary';
          return {
            worker_name: r.worker_name.trim(),
            work_note: workNote,
            salary_type: r.salary_type,
            working_days: workingDays,
            daily_rate: dailyRate,
            gross_amount: grossAmount,
            vacation_pay: vacationPay,
            ded1_label: ded1Label,
            ded2_label: ded2Label,
            ded3_label: ded3Label,
            pf,
            pt,
            esi,
            advance_deduction: advanceDeduction,
            other_deductions: otherDeductions,
            payout_mode: r.payout_mode,
            account_details: acctTrim,
            payout_label: acctTrim ? `${modeLabel} (${acctTrim})` : modeLabel,
            amount: netAmount,
          };
        })
        .filter((r) => r.amount > 0 || r.advance_deduction > 0);
      if (cleanRows.length === 0) {
        throw new Error('Please select or enter at least one worker and valid salary amount.');
      }
      const seenWorkers = new Set<string>();
      for (const item of cleanRows) {
        const key = item.worker_name.toLowerCase();
        if (seenWorkers.has(key)) {
          throw new Error(`Duplicate worker "${item.worker_name}" is added twice in the same salary sheet. Please combine or remove the duplicate row.`);
        }
        seenWorkers.add(key);
      }
      const totalSal = cleanRows.reduce((s, r) => s + r.amount, 0);
      const isEdit = editingSalaryReqId !== null && !payDirectFromUnitBank;
      const url = isEdit
        ? `${API_BASE}/accounts/requests/${editingSalaryReqId}/?company_id=${activeCompany.id}`
        : `${API_BASE}/accounts/requests/?company_id=${activeCompany.id}`;
      const method = isEdit ? 'PUT' : 'POST';
      const salPayload = {
        from_unit_id: salUnitId || getDefaultUnitId(),
        request_type: 'SALARY',
        title: salTitle.trim() || 'Worker Salary & Wages Sheet',
        details: salDetails,
        line_items: cleanRows,
        amount: totalSal,
        pay_directly_from_unit_bank: payDirectFromUnitBank,
        requested_by: user?.username || 'Division Staff',
      };
      try {
        const res = await fetch(url, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(salPayload),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to save salary sheet');
        setShowSalaryModal(false);
        setEditingSalaryReqId(null);
        setMsg(
          payDirectFromUnitBank
            ? `Salary Sheet ${data.request_no} paid directly from Division Bank & ready to print slips!`
            : isEdit
            ? `Salary Sheet ${data.request_no || editingSalaryReqNo} updated & saved!`
            : `Salary Sheet ${data.request_no} saved & ready for approval / Unit payout!`
        );
        await loadAll();
        if (onRefreshGlobal) onRefreshGlobal();
      } catch (netErr) {
        if (activeCompany?.id && isNetworkFailure(netErr)) {
          const queued = await enqueueOfflineVoucher({
            companyId: Number(activeCompany.id),
            unitId: String(salPayload.from_unit_id || ''),
            voucherType: 'UNIT_EXPENSE',
            endpoint: url,
            method,
            payload: salPayload,
          });
          setShowSalaryModal(false);
          setEditingSalaryReqId(null);
          setMsg(`Offline: Salary Sheet queued (${queued.localRef}). Auto-syncs when online.`);
          return;
        }
        throw netErr;
      }
    } catch (e) {
      setErr(getErrorMessage(e));
    }
  };

  const handleSubmitSalary = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitSalarySheet(false);
  };

  const openExpenseModal = (presetTopUp = false) => {
    setErr('');
    setMsg('');
    setExpCategory(presetTopUp ? 'Petty Cash Credit Top-Up Request' : EXPENSE_CATEGORIES[0]);
    setExpMode(presetTopUp ? 'HO_REQUEST' : 'COUNTER_RECEIPT');
    setExpPaymentMode(presetTopUp ? 'ONLINE' : 'CASH');
    const defUnit = getDefaultUnitId(presetTopUp);
    setExpUnitId(defUnit);
    const defUnitBank = banks.find((b: any) => matchesUnitBank(b, defUnit)) || visibleBanks[0];
    setExpBankId(String(defUnitBank?.id || ''));
    setExpPayee('');
    setExpAmount('');
    setExpNotes(presetTopUp ? 'Monthly lumpsum fund for Unit Petty Cash & operations' : '');
    setShowExpenseModal(true);
  };

  const handleSubmitExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    try {
      const targetU = expUnitId || getDefaultUnitId();
      const isTopUp = expCategory === 'Petty Cash Credit Top-Up Request';
      if (expMode === 'COUNTER_RECEIPT' && !isTopUp) {
        const expUrl = `${API_BASE}/accounts/petty-cash/?company_id=${activeCompany.id}`;
        const expPayload = {
          unit_id: targetU,
          txn_type: 'COUNTER_EXPENSE',
          posting_date: expDate,
          party_or_payee: expPayee,
          expense_head: expCategory,
          amount: expAmount,
          description: `${expNotes}${expNotes ? ' • ' : ''}Payment Mode: ${expPaymentMode}`,
          created_by: user?.username || 'Division Staff',
        };
        try {
          const res = await fetch(expUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(expPayload),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Failed to record counter receipt');
          setShowExpenseModal(false);
          setMsg(`Voucher ${data.voucher_no} (${expCategory}) settled & synced with HO!`);
        } catch (netErr) {
          if (activeCompany?.id && isNetworkFailure(netErr)) {
            const queued = await enqueueOfflineVoucher({
              companyId: Number(activeCompany.id),
              unitId: String(targetU || ''),
              voucherType: 'UNIT_EXPENSE',
              endpoint: expUrl,
              method: 'POST',
              payload: expPayload,
            });
            setShowExpenseModal(false);
            setMsg(`Offline: Counter expense queued (${queued.localRef}). Auto-syncs when online.`);
            return;
          }
          throw netErr;
        }
      } else {
        const isDirectBank = (expMode as string) === 'UNIT_BANK_DIRECT' && !isTopUp;
        const reqUrl = `${API_BASE}/accounts/requests/?company_id=${activeCompany.id}`;
        const reqPayload = {
          from_unit_id: targetU,
          request_type: isTopUp ? 'PETTY_TOPUP' : 'EXPENSE',
          title: isTopUp
            ? (expNotes.trim() ? `Lumpsum Unit Fund Request — ${expNotes.trim()}` : 'Monthly Lumpsum Unit Fund / Petty Cash Request')
            : `${expCategory}${expPayee ? ` - ${expPayee}` : ''}`,
          details: expNotes,
          line_items: expPayee ? [{ worker_name: expPayee, payout_mode: expPaymentMode === 'CASH' ? 'CASH' : 'BANK', amount: Number(expAmount || 0) }] : [],
          amount: Number(expAmount || 0),
          pay_directly_from_unit_bank: isDirectBank,
          bank_account_id: isDirectBank ? (expBankId || undefined) : undefined,
          requested_by: user?.username || 'Division Staff',
        };
        try {
          const res = await fetch(reqUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(reqPayload),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Failed to send request to HO');
          setShowExpenseModal(false);
          setMsg(isDirectBank ? `Paid directly from Division Bank (${data.request_no})!` : `Request ${data.request_no} sent to Head Office!`);
        } catch (netErr) {
          if (activeCompany?.id && isNetworkFailure(netErr)) {
            const queued = await enqueueOfflineVoucher({
              companyId: Number(activeCompany.id),
              unitId: String(targetU || ''),
              voucherType: 'UNIT_EXPENSE',
              endpoint: reqUrl,
              method: 'POST',
              payload: reqPayload,
            });
            setShowExpenseModal(false);
            setMsg(`Offline: Expense request queued (${queued.localRef}). Auto-syncs when online.`);
            return;
          }
          throw netErr;
        }
      }
      await loadAll();
      if (onRefreshGlobal) onRefreshGlobal();
    } catch (e) {
      setErr(getErrorMessage(e));
    }
  };

  const openCashBankModal = () => {
    setErr('');
    setMsg('');
    setCbAction('BANK_WITHDRAWAL');
    const defUnit = getDefaultUnitId();
    setCbUnitId(defUnit);
    const defUnitBank = banks.find((b: any) => matchesUnitBank(b, defUnit)) || visibleBanks[0];
    setCbFromBankId(String(defUnitBank?.id || ''));
    const altBank = banks.find((b: any) => String(b.id) !== String(defUnitBank?.id || '')) || defUnitBank;
    setCbToBankId(String(altBank?.id || ''));
    setCbAmount('');
    setCbRemarks('');
    setShowCashBankModal(true);
  };

  const handleSubmitCashBank = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    try {
      if (!isHOorAll && visibleBanks.length === 0) {
        throw new Error('No bank account is allocated to this division. Ask Head Office to assign a Bank Account first.');
      }
      if (cbAction === 'BANK_TO_BANK') {
        const res = await fetch(`${API_BASE}/accounts/bank-transfers/?company_id=${activeCompany.id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from_bank_id: cbFromBankId,
            to_bank_id: cbToBankId,
            posting_date: cbDate,
            amount: cbAmount,
            remarks: cbRemarks,
            created_by: user?.username || 'User',
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Bank-to-Bank transfer failed');
        setShowCashBankModal(false);
        setMsg(`Bank Transfer ${data.voucher_no || ''} recorded!`);
      } else {
        const res = await fetch(`${API_BASE}/accounts/petty-cash/?company_id=${activeCompany.id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            unit_id: cbUnitId || getDefaultUnitId(),
            txn_type: cbAction,
            bank_account_id: cbFromBankId || undefined,
            posting_date: cbDate,
            party_or_payee:
              cbAction === 'BANK_WITHDRAWAL'
                ? 'Division Bank Withdrawal'
                : cbAction === 'CASH_DEPOSIT'
                ? 'Cash Deposit to Bank'
                : 'Head Office Allocation',
            expense_head: cbAction === 'BANK_WITHDRAWAL' ? 'Bank Cash Withdrawal (+)' : 'Cash & Bank Transfer',
            amount: cbAmount,
            description: cbRemarks,
            created_by: user?.username || 'User',
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Cash & Bank transaction failed');
        setShowCashBankModal(false);
        setMsg(`Voucher ${data.voucher_no} saved!`);
      }
      await loadAll();
      if (onRefreshGlobal) onRefreshGlobal();
    } catch (e) {
      setErr(getErrorMessage(e));
    }
  };

  const handleSubmitScrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    try {
      const scrapUrl = `${API_BASE}/accounts/petty-cash/?company_id=${activeCompany.id}`;
      const scrapPayload = {
        unit_id: scrapUnitId || getDefaultUnitId(),
        txn_type: 'SCRAP_INCOME',
        posting_date: scrapDate,
        party_or_payee: scrapBuyer,
        expense_head: 'Scrap / Waste Cash Received (+)',
        amount: scrapAmount,
        description: scrapDesc,
        created_by: user?.username || 'Division Staff',
      };
      try {
        const res = await fetch(scrapUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(scrapPayload),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to record scrap cash');
        setShowScrapModal(false);
        setMsg(`Scrap Cash Voucher ${data.voucher_no} added (+) to unit counter!`);
      } catch (netErr) {
        if (activeCompany?.id && isNetworkFailure(netErr)) {
          const queued = await enqueueOfflineVoucher({
            companyId: Number(activeCompany.id),
            unitId: String(scrapPayload.unit_id || ''),
            voucherType: 'UNIT_EXPENSE',
            endpoint: scrapUrl,
            method: 'POST',
            payload: scrapPayload,
          });
          setShowScrapModal(false);
          setMsg(`Offline: Scrap cash entry queued (${queued.localRef}). Auto-syncs when online.`);
          return;
        }
        throw netErr;
      }
      await loadAll();
      if (onRefreshGlobal) onRefreshGlobal();
    } catch (e) {
      setErr(getErrorMessage(e));
    }
  };

  const handleResolveRequest = async (
    reqId: number,
    action: 'APPROVE' | 'RECONFIRM' | 'PAY_AND_POST' | 'PAY_SALARY' | 'ACCEPT_CLEAR' | 'REJECT',
    overrideMode?: 'FUND_UNIT_BANK' | 'BANK' | 'CASH',
    customNote?: string,
    selectedBankId?: string,
    workerIndices?: number[]
  ) => {
    setErr('');
    try {
      const tok = localStorage.getItem('access_token');
      const roleStr = String(user?.role || '');
      const modeCfg = resolveModes[reqId] || { mode: 'FUND_UNIT_BANK', bankId: String(banks[0]?.id || '') };
      const finalMode = overrideMode || modeCfg.mode;
      const requestRow = requests.find((row: any) => row.id === reqId);
      if (action === 'PAY_SALARY' && requestRow) {
        const lineItems = Array.isArray(requestRow.line_items) ? requestRow.line_items : [];
        const targetItems = lineItems.filter((item: any, idx: number) => {
          if (item?.is_paid) return false;
          if (workerIndices && workerIndices.length > 0 && !workerIndices.includes(idx)) return false;
          return true;
        });
        const cashTotal = targetItems.reduce((total: number, item: any) =>
          total + (String(item.payout_mode || 'BANK').toUpperCase() === 'CASH' ? Number(item.amount || 0) : 0), 0);
        const bankTotal = targetItems.reduce((total: number, item: any) =>
          total + (String(item.payout_mode || 'BANK').toUpperCase() !== 'CASH' ? Number(item.amount || 0) : 0), 0);
        if (cashTotal > 0) {
          const unitCash = pettyData.unit_balances.find((balance: any) =>
            String(balance.unit_id) === String(requestRow.from_unit_id)
          );
          const availableCash = Number(unitCash?.available_cash_balance ?? unitCash?.credit_balance ?? 0);
          if (availableCash < cashTotal) {
            setErr('Insufficient Unit Petty Cash balance. Withdraw cash from Unit Bank first.');
            return;
          }
        }
        if (bankTotal > 0) {
          const payoutBank = banks.find((bank: any) =>
            String(bank.id) === String(selectedBankId || '')
            && matchesUnitBank(bank, requestRow.from_unit_id)
          );
          if (!payoutBank) {
            setErr('Select an active Unit Bank account for this division.');
            return;
          }
          const availableBank = Number(payoutBank.available_balance ?? (Number(payoutBank.opening_balance || 0) + Number(payoutBank.current_balance || 0)));
          if (availableBank < bankTotal) {
            setErr('Insufficient balance in selected Unit Bank account.');
            return;
          }
        }
      }
      const targetUnitBank = banks.find((bank: any) =>
        matchesUnitBank(bank, requestRow?.from_unit_id)
      );
      const res = await fetch(`${API_BASE}/accounts/requests/${reqId}/resolve/?company_id=${activeCompany.id}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
          ...(roleStr ? { 'X-User-Role': roleStr } : {}),
        },
        body: JSON.stringify({
          action,
          payment_mode: finalMode,
          bank_account_id: selectedBankId || modeCfg.bankId || undefined,
          target_unit_bank_id: targetUnitBank?.id,
          worker_indices: workerIndices && workerIndices.length > 0 ? workerIndices : undefined,
          resolved_by: user?.first_name ? `${user.first_name} ${user.last_name || ''}`.trim() : (user?.username || 'Authorized User'),
          resolution_note: customNote !== undefined ? customNote : (action === 'REJECT' ? 'Rejected' : ''),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Action failed');
      setMsg(data.message || `Request ${data.request_no || ''} updated to ${data.status}!`);
      await loadAll();
      if (onRefreshGlobal) onRefreshGlobal();
    } catch (e) {
      setErr(getErrorMessage(e));
    }
  };

  const openSingleVoucherPrint = (t: any) => {
    setPrintHeaderTitle(`${t.voucher_no} — ${t.expense_head || t.txn_type}`);
    setPrintLayout('THREE_PART_A4');
    setPrintSlips([
      {
        voucher_no: t.voucher_no,
        posting_date: t.posting_date,
        unit_name: t.unit_name,
        title: t.expense_head || t.txn_type,
        party_or_bank: t.party_or_payee || 'Division Counter',
        payout_mode: String(t.description || '').includes('UPI') ? 'UPI' : String(t.description || '').includes('CHEQUE') ? 'CHEQUE' : 'CASH',
        gross_amount: Number(t.amount || 0),
        deductions: 0,
        amount: Number(t.amount || 0),
        remarks: t.description || '',
      },
    ]);
  };

  const openBulkSlipsPrint = (slips: any[], title: string) => {
    setPrintHeaderTitle(title);
    setPrintLayout('BULK_3_PER_A4');
    setPrintSlips(slips);
  };

  const visibleBalances = isHOorAll
    ? pettyData.unit_balances
    : pettyData.unit_balances.filter((b) => String(b.unit_id) === String(activeUnitId));

  const filteredTxns = pettyData.transactions.filter((t) => {
    if (!isHOorAll && String(t.unit_id) !== String(activeUnitId)) return false;
    const isPlus = ['BANK_WITHDRAWAL', 'HO_ALLOCATION', 'SCRAP_INCOME'].includes(t.txn_type);
    if (ledgerFilter === 'PLUS' && !isPlus) return false;
    if (ledgerFilter === 'MINUS' && isPlus) return false;
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      return (
        String(t.voucher_no || '').toLowerCase().includes(q) ||
        String(t.party_or_payee || '').toLowerCase().includes(q) ||
        String(t.expense_head || '').toLowerCase().includes(q) ||
        String(t.description || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const visibleRequests = isHOorAll
    ? requests
    : requests.filter((r) => String(r.from_unit_id) === String(activeUnitId));


  return (
    <div>
      {/* Header & 4 Action Buttons */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ fontSize: '23px', fontWeight: 'bold', margin: '0 0 4px 0' }}>
            Division Petty Cash, Wages &amp; Treasury {activeUnit ? `— ${activeUnit.name}` : '(Head Office Control)'}
          </h1>
          <p style={{ margin: 0, color: '#64748b', fontSize: '15px' }}>
            Bank Cash Withdrawal (+), Counter Expense &amp; Worker Advance (-), Worker Salary Sheets &amp; HO Bank Funding
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={openSalaryModal}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#4f46e5', color: '#fff', border: 'none', padding: '9px 14px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '13px' }}
          >
            <Users size={15} /> + Salary &amp; Wages
          </button>
          <button
            type="button"
            onClick={() => openExpenseModal(false)}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#dc2626', color: '#fff', border: 'none', padding: '9px 14px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '13px' }}
          >
            <ArrowDownCircle size={15} /> + Expense / Advance
          </button>
          <button
            type="button"
            onClick={() => openExpenseModal(true)}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#7c3aed', color: '#fff', border: 'none', padding: '9px 14px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '13px' }}
            title="Request lumpsum monthly funds (e.g. ₹5,00,000) from Head Office to your Unit Bank"
          >
            <Send size={15} /> + Request Lumpsum Fund
          </button>
          <button
            type="button"
            onClick={openCashBankModal}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#059669', color: '#fff', border: 'none', padding: '9px 14px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '13px' }}
          >
            <Landmark size={15} /> Cash &amp; Bank Transfer
          </button>
          <button
            type="button"
            onClick={() => {
              setErr('');
              setScrapUnitId(getDefaultUnitId());
              setScrapBuyer('');
              setScrapAmount('');
              setScrapDesc('');
              setShowScrapModal(true);
            }}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#0284c7', color: '#fff', border: 'none', padding: '9px 14px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '13px' }}
          >
            <Plus size={15} /> + Scrap Cash (+)
          </button>
        </div>
      </div>

      {msg && (
        <div style={{ background: '#f0fdf4', border: '1px solid #86efac', color: '#15803d', padding: '10px 14px', borderRadius: '8px', marginBottom: '14px', fontSize: '13px', fontWeight: 600 }}>
          {msg}
        </div>
      )}
      {err && (
        <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', padding: '10px 14px', borderRadius: '8px', marginBottom: '14px', fontSize: '13px' }}>
          {err}
        </div>
      )}

      {/* Division Cash & Unit Bank Balance Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '14px', marginBottom: '20px' }}>
        {visibleBalances.map((b) => (
          <div key={b.unit_id} style={{ background: '#fff', padding: '16px', borderRadius: '10px', border: '1px solid #e2e8f0', borderLeft: '4px solid #d97706', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '12px', fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>{b.name} — Cash Counter</span>
              <Wallet size={16} color="#d97706" />
            </div>
            <h2 style={{ margin: '8px 0', fontSize: '22px', color: Number(b.available_cash_balance ?? b.credit_balance) >= 0 ? '#15803d' : '#dc2626' }}>
              {symbol} {Number(b.available_cash_balance ?? b.credit_balance ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </h2>
            <div style={{ fontSize: '12px', color: '#64748b' }}>
              Cash In (+): {symbol}{Number(b.total_credited ?? b.total_allocated ?? 0).toFixed(0)} &nbsp;|&nbsp; Spent (-): {symbol}{Number(b.total_spent || 0).toFixed(0)}
            </div>
          </div>
        ))}
        {visibleBanks.map((bk: any) => {
          const bankAvail = Number(bk.available_balance ?? (Number(bk.opening_balance || 0) + Number(bk.current_balance || 0)));
          return (
            <div key={`bk_${bk.id}`} style={{ background: '#fff', padding: '16px', borderRadius: '10px', border: '1px solid #e2e8f0', borderLeft: '4px solid #0284c7', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '12px', fontWeight: 700, color: '#0369a1', textTransform: 'uppercase' }}>
                  {bk.account_name} {bk.unit_name ? `(${bk.unit_name})` : '(HO)'}
                </span>
                <Landmark size={16} color="#0284c7" />
              </div>
              <h2 style={{ margin: '8px 0', fontSize: '22px', color: bankAvail >= 0 ? '#0369a1' : '#dc2626' }}>
                {symbol} {bankAvail.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </h2>
              <div style={{ fontSize: '12px', color: '#64748b' }}>
                Unit Bank Balance {bk.account_number ? `• A/c ••••${String(bk.account_number).slice(-4)}` : ''}
              </div>
            </div>
          );
        })}
      </div>

      {/* Salary, Advance & Expense Requests Hub */}
      {(() => {
        const reqMonths = Array.from(new Set(visibleRequests.map((r: any) => String(r.request_date || r.created_at || '').slice(0, 7)).filter((m: string) => m.length === 7))).sort().reverse();
        const filteredHubRequests = visibleRequests.filter((r: any) => {
          const mStr = String(r.request_date || r.created_at || '').slice(0, 7);
          if (ledgerMonthFilter && ledgerMonthFilter !== 'ALL' && mStr && mStr !== ledgerMonthFilter) return false;
          const q = (ledgerSearch || '').trim().toLowerCase();
          if (!q) return true;
          const workerNames = Array.isArray(r.line_items) ? r.line_items.map((x: any) => x.worker_name || x.name || '').join(' ') : '';
          const hay = `${r.request_no || ''} ${r.title || ''} ${r.unit_name || ''} ${r.status || ''} ${r.notes || ''} ${workerNames}`.toLowerCase();
          return hay.includes(q);
        });
        const hubTotalAmt = filteredHubRequests.reduce((acc: number, r: any) => acc + Number(r.amount || 0), 0);
        return (
      <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '16px', marginBottom: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '16px', color: '#1e293b' }}>
              Salary Sheets, Worker Advances &amp; Head Office Treasury Approvals ({filteredHubRequests.length})
            </h2>
            <div style={{ fontSize: '12px', color: '#0284c7', fontWeight: 700, marginTop: '2px' }}>
              Filtered Total: {symbol} {hubTotalAmt.toFixed(2)}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <select
              value={ledgerMonthFilter || 'ALL'}
              onChange={(e) => setLedgerMonthFilter(e.target.value)}
              style={{ padding: '6px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px', background: '#f8fafc' }}
            >
              <option value="ALL">All Months</option>
              {reqMonths.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Search REQ#, worker, month..."
              value={ledgerSearch || ''}
              onChange={(e) => setLedgerSearch(e.target.value)}
              style={{ padding: '6px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px', width: '210px' }}
            />
          </div>
        </div>
        {filteredHubRequests.length === 0 ? (
          <p style={{ margin: 0, fontSize: '13px', color: '#64748b' }}>No matching salary or expense requests found.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            {filteredHubRequests.map((r) => {
              const hasWorkerRows = Array.isArray(r.line_items) && r.line_items.length > 0;
              const curMode = resolveModes[r.id] || { mode: 'FUND_UNIT_BANK' as const, bankId: String(banks[0]?.id || '') };
              const isRequestFromHO = businessUnits.find((u) => String(u.id) === String(r.from_unit_id))?.unit_type === 'HO';
              const salaryBanks = banks.filter((bank: any) => matchesUnitBank(bank, r.from_unit_id));
              const headOfficeBanks = banks.filter((bank: any) =>
                !bank.unit_id || String(bank.unit_name || '').toLowerCase().includes('head office')
              );
              const selectedHeadOfficeBankId = headOfficeBanks.some((bank: any) => String(bank.id) === String(curMode.bankId))
                ? curMode.bankId
                : String(headOfficeBanks[0]?.id || '');
              const selectedSalaryBankId = salaryBanks.some((bank: any) => String(bank.id) === String(curMode.salaryBankId))
                ? String(curMode.salaryBankId)
                : String(salaryBanks[0]?.id || '');
              const bankSum = hasWorkerRows
                ? r.line_items.filter((x: any) => String(x.payout_mode || 'BANK').toUpperCase() !== 'CASH').reduce((s: number, x: any) => s + Number(x.amount || 0), 0)
                : Number(r.amount || 0);
              const cashSum = hasWorkerRows
                ? r.line_items.filter((x: any) => String(x.payout_mode || '').toUpperCase() === 'CASH').reduce((s: number, x: any) => s + Number(x.amount || 0), 0)
                : 0;
              const unpaidItems = hasWorkerRows
                ? r.line_items.filter((x: any) => !x.is_paid && r.status !== 'COMPLETED_PAID' && r.status !== 'CLOSED')
                : [];
              const unpaidBankSum = unpaidItems
                .filter((x: any) => String(x.payout_mode || 'BANK').toUpperCase() !== 'CASH')
                .reduce((s: number, x: any) => s + Number(x.amount || 0), 0);
              const unpaidCashSum = unpaidItems
                .filter((x: any) => String(x.payout_mode || '').toUpperCase() === 'CASH')
                .reduce((s: number, x: any) => s + Number(x.amount || 0), 0);
              const paidCount = hasWorkerRows
                ? r.line_items.filter((x: any) => Boolean(x.is_paid) || r.status === 'COMPLETED_PAID' || r.status === 'CLOSED').length
                : 0;
              const unitCashCard = pettyData.unit_balances.find((b: any) => String(b.unit_id) === String(r.from_unit_id));
              const unitAvailCash = Number(unitCashCard?.available_cash_balance ?? unitCashCard?.credit_balance ?? 0);
              const activeSalaryBankObj = salaryBanks.find((bk: any) => String(bk.id) === String(selectedSalaryBankId));
              const unitAvailBank = activeSalaryBankObj
                ? Number(activeSalaryBankObj.available_balance ?? (Number(activeSalaryBankObj.opening_balance || 0) + Number(activeSalaryBankObj.current_balance || 0)))
                : 0;
              const roleUpper = String(user?.role || '').trim().toUpperCase().replace(/\s+/g, '_');
              const canApproveReq = isHOorAll || ['ADMIN', 'OWNER', 'SUPERADMIN', 'GM', 'CEO', 'CA', 'MANAGER', 'HEADOFFICE_(CA)', 'HEADOFFICE_CA'].includes(roleUpper);
              const canOperatePayout = isHOorAll || ['ADMIN', 'OWNER', 'SUPERADMIN', 'CA', 'HEADOFFICE_(CA)', 'HEADOFFICE_CA', 'ACCOUNTS', 'ACCOUNTANT', 'ACCOUNTS_&_TREASURY'].includes(roleUpper);

              return (
                <div key={r.id} style={{ border: '1px solid #cbd5e1', borderRadius: '8px', padding: '14px', background: r.status === 'OPEN' ? '#fffbeb' : '#f8fafc' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '10px' }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: '17px', color: '#0f172a' }}>{r.request_no}</strong>
                        <span style={{ fontSize: '11px', fontWeight: 700, padding: '2px 7px', borderRadius: '4px', background: '#e0e7ff', color: '#3730a3' }}>{r.from_unit_name}</span>
                        <span style={{
                          fontSize: '11px', fontWeight: 700, padding: '2px 8px', borderRadius: '4px',
                          background: r.status === 'OPEN' ? '#fef3c7' : r.status === 'APPROVED' ? (paidCount > 0 ? '#e0f2fe' : '#dbeafe') : r.status === 'RECONFIRM_NEEDED' ? '#fee2e2' : r.status === 'COMPLETED_PAID' ? '#bbf7d0' : r.status === 'CLOSED' ? '#dcfce7' : '#fee2e2',
                          color: r.status === 'OPEN' ? '#92400e' : r.status === 'APPROVED' ? '#1e40af' : r.status === 'RECONFIRM_NEEDED' ? '#b91c1c' : r.status === 'COMPLETED_PAID' ? '#14532d' : r.status === 'CLOSED' ? '#166534' : '#991b1b'
                        }}>
                          {r.status === 'OPEN'
                            ? `PENDING APPROVAL (${r.current_approver_role || 'EXEC'})`
                            : r.status === 'APPROVED'
                            ? (paidCount > 0 ? `PARTIAL PAID (${paidCount}/${r.line_items.length})` : 'READY FOR PAYMENT (UNPAID IN GL)')
                            : r.status === 'RECONFIRM_NEEDED'
                            ? 'RE-CONFIRM QUERY'
                            : r.status === 'COMPLETED_PAID'
                            ? 'PAID & GL POSTED'
                            : r.status}
                        </span>
                        {r.approved_by_name && (
                          <span style={{ fontSize: '11px', fontWeight: 700, padding: '2px 7px', borderRadius: '4px', background: '#ecfdf5', color: '#065f46', border: '1px solid #a7f3d0' }}>
                            ✓ Approved by {r.approved_by_role} - {r.approved_by_name}
                          </span>
                        )}
                        <span style={{ fontSize: '12.5px', color: '#64748b' }}>{r.posting_date} • by {r.requested_by}</span>
                      </div>
                      <h3 style={{ margin: '5px 0 3px 0', fontSize: '15px' }}>{r.title}</h3>
                      {r.reconfirm_note && (
                        <div style={{ marginTop: '6px', padding: '6px 10px', background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: '6px', fontSize: '12px', color: '#991c1c', fontWeight: 600 }}>
                          ❓ Accounts Re-Confirm Query: {r.reconfirm_note}
                        </div>
                      )}
                      {r.details && <p style={{ margin: '0 0 6px 0', fontSize: '12px', color: '#475569' }}>{r.details}</p>}
                      {hasWorkerRows && (
                        <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#334155', marginTop: '4px' }}>
                          {r.request_type === 'SALARY' ? 'Planned worker payout:' : 'Treasury Split:'} <span style={{ color: '#0369a1' }}>Bank/UPI: {symbol}{bankSum.toFixed(2)}</span> &nbsp;|&nbsp; <span style={{ color: '#b45309' }}>{r.request_type === 'SALARY' ? 'Cash payout' : 'Unit Cash Withdrawal'}: {symbol}{cashSum.toFixed(2)}</span>
                        </div>
                      )}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px' }}>
                      <strong style={{ fontSize: '17px', color: '#0f172a' }}>{symbol} {Number(r.amount || 0).toFixed(2)}</strong>
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                        {r.status === 'OPEN' && r.request_type === 'SALARY' && (
                          <button
                            type="button"
                            onClick={() => openEditSalaryModal(r)}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#fff', color: '#4f46e5', border: '1px solid #4f46e5', padding: '5px 9px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '12px' }}
                          >
                            <Edit3 size={12} /> Review / Edit
                          </button>
                        )}
                        {hasWorkerRows && r.request_type === 'SALARY' && (
                          <button
                            type="button"
                            onClick={() =>
                              openBulkSlipsPrint(
                                r.line_items.map((li: any, idx: number) => ({
                                  voucher_no: `${r.request_no}-${idx + 1}`,
                                  posting_date: r.posting_date,
                                  unit_name: r.from_unit_name,
                                  title: `${r.title} • ${li.work_note || 'Salary'}`,
                                  party_or_bank: `${li.worker_name}${li.account_details ? ` (${li.account_details})` : ''}`,
                                  payout_mode: li.payout_mode || 'BANK',
                                  gross_amount: Number(li.gross_amount || li.amount || 0),
                                  vacation_pay: Number(li.vacation_pay || 0),
                                  ded1_label: li.ded1_label || 'PF',
                                  pf: Number(li.pf || 0),
                                  ded2_label: li.ded2_label || 'PT',
                                  pt: Number(li.pt || 0),
                                  ded3_label: li.ded3_label || 'ESI',
                                  esi: Number(li.esi || 0),
                                  advance_deduction: Number(li.advance_deduction || 0),
                                  other_deductions: Number(li.other_deductions || 0),
                                  amount: Number(li.amount || 0),
                                  remarks: r.details || '',
                                })),
                                `${r.request_no} Pay Slips`
                              )
                            }
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#f1f5f9', color: '#0f172a', border: '1px solid #cbd5e1', padding: '5px 9px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '12px' }}
                          >
                            <Printer size={12} /> Print Slips
                          </button>
                        )}
                        {/* STEP 2: Executive / Manager / GM / CEO / CA / Owner Approval */}
                        {canApproveReq && (r.status === 'OPEN' || r.status === 'RECONFIRM_NEEDED') && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleResolveRequest(r.id, 'APPROVE')}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#2563eb', color: '#fff', border: 'none', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '12px' }}
                            >
                              <CheckCircle size={13} /> {r.status === 'RECONFIRM_NEEDED' ? 'Re-Confirm & Forward to Accounts' : 'Approve & Send to Accounts'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleResolveRequest(r.id, 'REJECT')}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#ef4444', color: '#fff', border: 'none', padding: '6px 9px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '12px' }}
                            >
                              <XCircle size={13} />
                            </button>
                          </>
                        )}

                        {/* STEP 3-5: Accounts Department Payment & Auto-GL Posting + Re-Confirm Query */}
                        {canOperatePayout && r.status === 'APPROVED' && (
                          <>
                            {r.request_type === 'SALARY' ? (
                              <>
                                {isHOorAll && !isRequestFromHO && (
                                  <>
                                    <select
                                      value={selectedHeadOfficeBankId}
                                      onChange={(e) => setResolveModes({ ...resolveModes, [r.id]: { ...curMode, bankId: e.target.value } })}
                                      aria-label="Head Office source bank"
                                      style={{ padding: '5px 7px', borderRadius: '5px', border: '1px solid #cbd5e1', fontSize: '12.5px' }}
                                    >
                                      {headOfficeBanks.map((bk: any) => (
                                        <option key={bk.id} value={String(bk.id)}>{formatBankLabel(bk)}</option>
                                      ))}
                                    </select>
                                    <button
                                      type="button"
                                      onClick={() => void handleResolveRequest(r.id, 'PAY_AND_POST', 'FUND_UNIT_BANK', undefined, selectedHeadOfficeBankId)}
                                      style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#4f46e5', color: '#fff', border: 'none', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '12px' }}
                                    >
                                      <Landmark size={13} /> Fund Unit Bank Only
                                    </button>
                                  </>
                                )}
                                {unpaidItems.some((item: any) => String(item.payout_mode || 'BANK').toUpperCase() !== 'CASH') && (
                                  <select
                                    value={selectedSalaryBankId}
                                    onChange={(e) => setResolveModes({
                                      ...resolveModes,
                                      [r.id]: { ...curMode, salaryBankId: e.target.value },
                                    })}
                                    aria-label="Unit Bank payout account"
                                    style={{ padding: '5px 7px', borderRadius: '5px', border: '1px solid #cbd5e1', fontSize: '12.5px' }}
                                  >
                                    {salaryBanks.map((bk: any) => (
                                      <option key={bk.id} value={String(bk.id)}>{formatBankLabel(bk)}</option>
                                    ))}
                                  </select>
                                )}
                                {unpaidItems.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => void handleResolveRequest(r.id, 'PAY_SALARY', undefined, undefined, selectedSalaryBankId)}
                                    style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#16a34a', color: '#fff', border: 'none', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '12px' }}
                                  >
                                    <CheckCircle size={13} /> {paidCount > 0 ? `Pay All Remaining (${unpaidItems.length})` : 'Pay All'}
                                  </button>
                                )}
                              </>
                            ) : (
                              <>
                                {(() => {
                                  const expenseBankChoices = salaryBanks.length > 0 ? [...salaryBanks, ...headOfficeBanks] : banks;
                                  const selectedExpBankId = expenseBankChoices.some((bk: any) => String(bk.id) === String(curMode.bankId))
                                    ? curMode.bankId
                                    : String(salaryBanks[0]?.id || headOfficeBanks[0]?.id || banks[0]?.id || '');
                                  const selectedHoFundBankId = headOfficeBanks.some((bk: any) => String(bk.id) === String(curMode.bankId))
                                    ? curMode.bankId
                                    : String(headOfficeBanks[0]?.id || '');
                                  return (
                                    <>
                                      {r.request_type === 'PETTY_TOPUP' ? (
                                        <>
                                          <select
                                            value={selectedHoFundBankId}
                                            onChange={(e) => setResolveModes({ ...resolveModes, [r.id]: { ...curMode, bankId: e.target.value } })}
                                            style={{ padding: '5px 7px', borderRadius: '5px', border: '1px solid #cbd5e1', fontSize: '12.5px' }}
                                          >
                                            {(headOfficeBanks.length > 0 ? headOfficeBanks : banks).map((bk: any) => (
                                              <option key={bk.id} value={String(bk.id)}>{formatBankLabel(bk)}</option>
                                            ))}
                                          </select>
                                          <button
                                            type="button"
                                            onClick={() => void handleResolveRequest(r.id, 'PAY_AND_POST', 'FUND_UNIT_BANK', undefined, selectedHoFundBankId)}
                                            style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#4f46e5', color: '#fff', border: 'none', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '12px' }}
                                          >
                                            <Landmark size={13} /> Transfer to Unit Bank &amp; Post GL
                                          </button>
                                        </>
                                      ) : (
                                        <>
                                          <select
                                            value={selectedExpBankId}
                                            onChange={(e) => setResolveModes({ ...resolveModes, [r.id]: { ...curMode, bankId: e.target.value } })}
                                            style={{ padding: '5px 7px', borderRadius: '5px', border: '1px solid #cbd5e1', fontSize: '12.5px' }}
                                          >
                                            {expenseBankChoices.map((bk: any) => (
                                              <option key={bk.id} value={String(bk.id)}>{formatBankLabel(bk)}</option>
                                            ))}
                                          </select>
                                          <button
                                            type="button"
                                            onClick={() => void handleResolveRequest(r.id, 'PAY_AND_POST', 'BANK', undefined, selectedExpBankId)}
                                            style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#16a34a', color: '#fff', border: 'none', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '12px' }}
                                          >
                                            <CheckCircle size={13} /> Pay from Selected Bank &amp; Post GL
                                          </button>
                                          {isHOorAll && !isRequestFromHO && headOfficeBanks.length > 0 && (
                                            <button
                                              type="button"
                                              onClick={() => void handleResolveRequest(r.id, 'PAY_AND_POST', 'FUND_UNIT_BANK', undefined, selectedHoFundBankId)}
                                              style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#4f46e5', color: '#fff', border: 'none', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '12px' }}
                                            >
                                              <Landmark size={13} /> Transfer to Unit Bank &amp; Post GL
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            onClick={() => void handleResolveRequest(r.id, 'PAY_AND_POST', 'CASH')}
                                            style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#d97706', color: '#fff', border: 'none', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '12px' }}
                                          >
                                            Complete Cash &amp; Post GL
                                          </button>
                                        </>
                                      )}
                                    </>
                                  );
                                })()}
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                const q = window.prompt('Enter Re-confirmation question for Department / Approver:');
                                if (q && q.trim()) void handleResolveRequest(r.id, 'RECONFIRM', undefined, q.trim());
                              }}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#fef2f2', color: '#b91c1c', border: '1px solid #fca5a5', padding: '6px 9px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '12px' }}
                            >
                              ❓ Ask Re-Confirm
                            </button>
                          </>
                        )}

                        {/* STEP 6: Originating Department Acknowledges & Clears */}
                        {r.status === 'COMPLETED_PAID' && (
                          <button
                            type="button"
                            onClick={() => void handleResolveRequest(r.id, 'ACCEPT_CLEAR')}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#059669', color: '#fff', border: 'none', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontWeight: 700, fontSize: '12px' }}
                          >
                            <CheckCircle size={13} /> Accept &amp; Clear
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {r.request_type === 'SALARY' && r.status === 'APPROVED' && unpaidItems.length > 0 && (
                    <div style={{ marginTop: '10px', padding: '10px 12px', borderRadius: '8px', background: '#f8fafc', border: '1px solid #cbd5e1', display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', justifyContent: 'space-between', fontSize: '12px' }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', alignItems: 'center' }}>
                        {unpaidCashSum > 0 && (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 9px', borderRadius: '6px', background: unitAvailCash >= unpaidCashSum ? '#f0fdf4' : '#fef2f2', border: `1px solid ${unitAvailCash >= unpaidCashSum ? '#86efac' : '#fca5a5'}`, color: unitAvailCash >= unpaidCashSum ? '#15803d' : '#b91c1c', fontWeight: 700 }}>
                            <span>Cash Check: Counter {symbol}{unitAvailCash.toFixed(2)} / Needed {symbol}{unpaidCashSum.toFixed(2)}</span>
                            <span>{unitAvailCash >= unpaidCashSum ? '✓ Cash OK' : `⚠ Short ${symbol}${(unpaidCashSum - unitAvailCash).toFixed(2)}`}</span>
                          </div>
                        )}
                        {unpaidBankSum > 0 && (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 9px', borderRadius: '6px', background: unitAvailBank >= unpaidBankSum ? '#f0fdf4' : '#fef2f2', border: `1px solid ${unitAvailBank >= unpaidBankSum ? '#86efac' : '#fca5a5'}`, color: unitAvailBank >= unpaidBankSum ? '#15803d' : '#b91c1c', fontWeight: 700 }}>
                            <span>Unit Bank Check: {activeSalaryBankObj ? activeSalaryBankObj.account_name : 'No Unit Bank'} {symbol}{unitAvailBank.toFixed(2)} / Needed {symbol}{unpaidBankSum.toFixed(2)}</span>
                            <span>{unitAvailBank >= unpaidBankSum ? '✓ Bank OK' : `⚠ Short ${symbol}${(unpaidBankSum - unitAvailBank).toFixed(2)}`}</span>
                          </div>
                        )}
                      </div>
                      {unpaidCashSum > 0 && unitAvailCash < unpaidCashSum && (
                        <button
                          type="button"
                          onClick={openCashBankModal}
                          style={{ background: '#d97706', color: '#fff', border: 'none', padding: '5px 10px', borderRadius: '6px', fontWeight: 700, fontSize: '11.5px', cursor: 'pointer' }}
                        >
                          + Withdraw Cash from Unit Bank
                        </button>
                      )}
                    </div>
                  )}

                  {hasWorkerRows && (
                    <div style={{ background: '#fff', padding: '8px 12px', borderRadius: '6px', border: '1px solid #e2e8f0', fontSize: '12px', marginTop: '8px' }}>
                      {r.line_items.map((li: any, idx: number) => {
                        const pMode = String(li.payout_mode || 'BANK').toUpperCase();
                        const isLinePaid = Boolean(li.is_paid) || r.status === 'COMPLETED_PAID' || r.status === 'CLOSED';
                        const lineAmt = Number(li.amount || 0);
                        const canPayThisLine = r.request_type === 'SALARY' && r.status === 'APPROVED' && !isLinePaid && canOperatePayout && lineAmt > 0;
                        const rowHasFunds = pMode === 'CASH' ? unitAvailCash >= lineAmt : unitAvailBank >= lineAmt;
                        return (
                          <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', padding: '5px 0', borderBottom: idx < r.line_items.length - 1 ? '1px dashed #e2e8f0' : 'none', flexWrap: 'wrap' }}>
                            <span>
                              <strong>{li.worker_name || li.item_name}</strong>
                              <span style={{ marginLeft: '6px', padding: '1px 6px', borderRadius: '4px', fontSize: '10px', fontWeight: 700, background: pMode === 'CASH' ? '#fef3c7' : pMode === 'UPI' ? '#f3e8ff' : '#e0f2fe', color: pMode === 'CASH' ? '#b45309' : pMode === 'UPI' ? '#7c3aed' : '#0369a1' }}>
                                {pMode}{li.account_details ? ` • ${li.account_details}` : ''}
                              </span>
                              {r.request_type === 'SALARY' && (
                                <span style={{
                                  marginLeft: '6px',
                                  padding: '1px 6px',
                                  borderRadius: '4px',
                                  fontSize: '10px',
                                  fontWeight: 800,
                                  background: isLinePaid ? '#dcfce7' : '#fee2e2',
                                  color: isLinePaid ? '#15803d' : '#b91c1c',
                                }}>
                                  {isLinePaid ? `PAID${li.paid_date ? ` (${li.paid_date})` : ''}` : 'UNPAID'}
                                </span>
                              )}
                              {r.request_type === 'SALARY'
                                ? ` — ${li.salary_type === 'HOURLY'
                                  ? `${li.working_days || 0} hrs x ${symbol}${Number(li.daily_rate || 0).toFixed(2)}`
                                  : li.salary_type === 'DAILY'
                                  ? `${li.working_days || 0} days x ${symbol}${Number(li.daily_rate || 0).toFixed(2)}`
                                  : 'Monthly Salary'}`
                                : ' — Expense / Payee'}
                              {r.request_type === 'SALARY'
                                ? ` | Gross ${symbol}${Number(li.gross_amount || li.amount || 0).toFixed(2)}${Number(li.vacation_pay || 0) > 0 ? ` (incl. Vac ${symbol}${Number(li.vacation_pay).toFixed(2)})` : ''} | Ded. ${li.ded1_label || 'PF'} ${symbol}${Number(li.pf || 0).toFixed(2)}, ${li.ded2_label || 'PT'} ${symbol}${Number(li.pt || 0).toFixed(2)}, ${li.ded3_label || 'ESI'} ${symbol}${Number(li.esi || 0).toFixed(2)}${Number(li.advance_deduction || 0) > 0 ? `, Adv. Deduct ${symbol}${Number(li.advance_deduction).toFixed(2)}` : ''}${Number(li.other_deductions || 0) > 0 ? `, Other ${symbol}${Number(li.other_deductions).toFixed(2)}` : ''}`
                                : ''}
                            </span>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', whiteSpace: 'nowrap' }}>
                              <strong>Net {symbol} {lineAmt.toFixed(2)}</strong>
                              {canPayThisLine && (
                                <button
                                  type="button"
                                  title={rowHasFunds ? `Pay ${li.worker_name} via ${pMode}` : `Insufficient ${pMode === 'CASH' ? 'Unit Cash' : 'Unit Bank'} balance`}
                                  onClick={() => void handleResolveRequest(r.id, 'PAY_SALARY', undefined, undefined, selectedSalaryBankId, [idx])}
                                  style={{
                                    background: rowHasFunds ? '#16a34a' : '#94a3b8',
                                    color: '#fff',
                                    border: 'none',
                                    padding: '3px 9px',
                                    borderRadius: '5px',
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                  }}
                                >
                                  Pay {pMode === 'CASH' ? 'Cash' : 'Bank/UPI'}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {(r.resolution_note || r.resolved_by) && r.status !== 'OPEN' && (
                    <div style={{ fontSize: '12px', color: '#15803d', marginTop: '7px', fontWeight: 600 }}>
                      {r.request_type === 'SALARY'
                        ? `✓ ${formatTreasurySplit(r)} (by ${r.resolved_by || 'Accounts Dept'})`
                        : `✓ ${r.status === 'COMPLETED_PAID' || r.status === 'CLOSED' ? 'PAID & Completed' : r.status} by ${r.resolved_by || 'Accounts Dept'}${r.resolved_at ? ` on ${r.resolved_at}` : ''}${r.payment_mode ? ` • ${r.payment_mode}` : ''}${r.payment_ref_no ? ` (Ref: ${r.payment_ref_no})` : ''}${r.resolution_note ? ` — ${r.resolution_note}` : ''}`}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      ); })()}

      {/* Division Petty Cash & Counter Voucher Ledger */}
      <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '16px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '10px' }}>
          <h2 style={{ margin: 0, fontSize: '16px', color: '#1e293b' }}>
            Division Petty Cash, Bank Withdrawals &amp; Worker Advances ({filteredTxns.length})
          </h2>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <input
              type="text"
              placeholder="Search voucher, worker, payee..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              style={{ padding: '6px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12.5px' }}
            />
            {(['ALL', 'PLUS', 'MINUS'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setLedgerFilter(f)}
                style={{
                  padding: '6px 10px', borderRadius: '6px', fontSize: '12px', fontWeight: 700, cursor: 'pointer',
                  border: ledgerFilter === f ? '1px solid #0f172a' : '1px solid #cbd5e1',
                  background: ledgerFilter === f ? '#0f172a' : '#fff',
                  color: ledgerFilter === f ? '#fff' : '#334155',
                }}
              >
                {f === 'ALL' ? 'All' : f === 'PLUS' ? '+ Plus (Cash In)' : '- Minus (Expense/Advance)'}
              </button>
            ))}
          </div>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
            <thead>
              <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', textAlign: 'left' }}>
                <th style={{ padding: '9px' }}>Voucher</th>
                <th style={{ padding: '9px' }}>Date</th>
                <th style={{ padding: '9px' }}>Division</th>
                <th style={{ padding: '9px' }}>Head / Category</th>
                <th style={{ padding: '9px' }}>Payee / Worker</th>
                <th style={{ padding: '9px', textAlign: 'right' }}>Amount</th>
                <th style={{ padding: '9px', textAlign: 'center' }}>Slip</th>
              </tr>
            </thead>
            <tbody>
              {filteredTxns.map((t) => {
                const isPlus = ['BANK_WITHDRAWAL', 'HO_ALLOCATION', 'SCRAP_INCOME'].includes(t.txn_type);
                return (
                  <tr key={t.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '9px', fontWeight: 700 }}>{t.voucher_no}</td>
                    <td style={{ padding: '9px' }}>{t.posting_date}</td>
                    <td style={{ padding: '9px' }}>{t.unit_name}</td>
                    <td style={{ padding: '9px' }}>
                      <span style={{ fontWeight: 600 }}>{t.expense_head}</span>
                      {t.description && <div style={{ fontSize: '11px', color: '#64748b' }}>{t.description}</div>}
                    </td>
                    <td style={{ padding: '9px' }}>{t.party_or_payee || '—'}</td>
                    <td style={{ padding: '9px', textAlign: 'right', fontWeight: 700, color: isPlus ? '#15803d' : '#dc2626' }}>
                      {isPlus ? '+' : '-'} {symbol} {Number(t.amount || 0).toFixed(2)}
                    </td>
                    <td style={{ padding: '9px', textAlign: 'center' }}>
                      <button
                        type="button"
                        onClick={() => openSingleVoucherPrint(t)}
                        style={{ padding: '4px 8px', borderRadius: '5px', border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600 }}
                      >
                        <Printer size={12} style={{ verticalAlign: 'middle' }} /> Print
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL 1: + Salary & Wages */}
      {showSalaryModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200 }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '880px', maxWidth: '96vw', padding: '22px', maxHeight: '92vh', overflowY: 'auto', boxSizing: 'border-box' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '17px', color: '#312e81' }}>
              {editingSalaryReqId
                ? `Review & Edit Salary Sheet (${editingSalaryReqNo})`
                : '+ Salary & Wages Payout Sheet'}
            </h3>
            <form onSubmit={handleSubmitSalary} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.25fr 1.25fr', gap: '10px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>Division / Unit *</label>
                  <select
                    value={salUnitId}
                    onChange={(e) => {
                      const nextUnit = e.target.value;
                      setSalUnitId(nextUnit);
                      setSalaryRows([{ is_new_worker: false, worker_name: '', salary_type: 'MONTHLY', working_days: '', daily_rate: '', gross_amount: '', vacation_pay: '0', pf: '', pt: '', esi: '', advance_deduction: '0', pending_advance: 0, other_deductions: '', payout_mode: 'BANK', account_details: '' }]);
                      void fetchUnitWorkers(nextUnit);
                    }}
                    disabled={!isHOorAll}
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                  >
                    {(allUnitsList.length ? allUnitsList : divisionUnits).map((u) => (
                      <option key={u.id} value={String(u.id)}>{u.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>Country / State Payroll Rules</label>
                  <select
                    value={payrollRegionId}
                    onChange={(e) => handleSelectPayrollRegion(e.target.value)}
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #a5b4fc', background: '#eef2ff', fontWeight: 700, color: '#312e81', marginTop: '4px', boxSizing: 'border-box' }}
                  >
                    {PAYROLL_REGIONS.map((reg) => (
                      <option key={reg.id} value={reg.id}>{reg.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><label style={{ fontSize: '12px', fontWeight: 600 }}>Salary Period / Title *</label><button type="button" onClick={() => setSalTitle('Dec 2026 Worker Salary Sheet')} style={{ fontSize: '10.5px', color: '#0284c7', background: '#e0f2fe', border: '1px solid #bae6fd', borderRadius: '4px', padding: '1px 6px', cursor: 'pointer', fontWeight: 600 }}>Use Example</button></div>
                  <input
                    type="text"
                    required
                    value={salTitle}
                    onChange={(e) => setSalTitle(e.target.value)}
                    placeholder="e.g. Dec 2026 Worker Salary Sheet"
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                  />
                </div>
              </div>

              <div style={{ background: '#eef2ff', border: '1px solid #c7d2fe', borderRadius: '8px', padding: '10px 12px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: '8px', alignItems: 'end' }}>
                <div>
                  <div style={{ display: 'flex', gap: '4px', marginBottom: '3px' }}>
                    <input
                      type="text"
                      value={ded1Label}
                      onChange={(e) => setDed1Label(e.target.value)}
                      style={{ width: '65%', padding: '2px 4px', fontSize: '10px', fontWeight: 700, color: '#3730a3', border: '1px solid #c7d2fe', borderRadius: '4px', background: '#fff' }}
                    />
                    <span style={{ fontSize: '10px', fontWeight: 700, color: '#3730a3', alignSelf: 'center' }}>(%)</span>
                  </div>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={pfPercent}
                    onChange={(e) => {
                      setPfPercent(e.target.value);
                      setSalaryRows((prev) => prev.map((r) => applyStatutoryDeductions(r, Number(e.target.value || 0))));
                    }}
                    style={{ width: '100%', padding: '5px 7px', borderRadius: '5px', border: '1px solid #a5b4fc', fontSize: '12px', fontWeight: 700, boxSizing: 'border-box' }}
                  />
                </div>

                <div>
                  <div style={{ display: 'flex', gap: '4px', marginBottom: '3px' }}>
                    <input
                      type="text"
                      value={ded3Label}
                      onChange={(e) => setDed3Label(e.target.value)}
                      style={{ width: '65%', padding: '2px 4px', fontSize: '10px', fontWeight: 700, color: '#3730a3', border: '1px solid #c7d2fe', borderRadius: '4px', background: '#fff' }}
                    />
                    <span style={{ fontSize: '10px', fontWeight: 700, color: '#3730a3', alignSelf: 'center' }}>(%)</span>
                  </div>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={esiPercent}
                    onChange={(e) => {
                      setEsiPercent(e.target.value);
                      setSalaryRows((prev) => prev.map((r) => applyStatutoryDeductions(r, Number(pfPercent || 0), Number(e.target.value || 0))));
                    }}
                    style={{ width: '100%', padding: '5px 7px', borderRadius: '5px', border: '1px solid #a5b4fc', fontSize: '12px', fontWeight: 700, boxSizing: 'border-box' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '10.5px', fontWeight: 700, color: '#3730a3', marginBottom: '3px' }}>{ded3Label} Max Ceiling ({symbol})</label>
                  <input
                    type="number"
                    min="0"
                    step="100"
                    placeholder="0 = No Limit"
                    value={esiCeiling}
                    onChange={(e) => {
                      setEsiCeiling(e.target.value);
                      setSalaryRows((prev) => prev.map((r) => applyStatutoryDeductions(r, Number(pfPercent || 0), Number(esiPercent || 0), Number(e.target.value || 0))));
                    }}
                    style={{ width: '100%', padding: '5px 7px', borderRadius: '5px', border: '1px solid #a5b4fc', fontSize: '12px', fontWeight: 700, boxSizing: 'border-box' }}
                  />
                </div>

                <div>
                  <div style={{ display: 'flex', gap: '4px', marginBottom: '3px' }}>
                    <input
                      type="text"
                      value={ded2Label}
                      onChange={(e) => setDed2Label(e.target.value)}
                      style={{ width: '65%', padding: '2px 4px', fontSize: '10px', fontWeight: 700, color: '#3730a3', border: '1px solid #c7d2fe', borderRadius: '4px', background: '#fff' }}
                    />
                    <span style={{ fontSize: '10px', fontWeight: 700, color: '#3730a3', alignSelf: 'center' }}>(%)</span>
                  </div>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    placeholder="0 = Slab/Fixed"
                    value={ptTaxPercent}
                    onChange={(e) => {
                      setPtTaxPercent(e.target.value);
                      setSalaryRows((prev) => prev.map((r) => applyStatutoryDeductions(r, Number(pfPercent || 0), Number(esiPercent || 0), Number(esiCeiling || 0), autoPtGujarat, Number(e.target.value || 0))));
                    }}
                    style={{ width: '100%', padding: '5px 7px', borderRadius: '5px', border: '1px solid #a5b4fc', fontSize: '12px', fontWeight: 700, boxSizing: 'border-box' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '10.5px', fontWeight: 700, color: '#15803d', marginBottom: '3px' }}>Vacation / Bonus (+%)</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    value={vacationPayPct}
                    onChange={(e) => {
                      setVacationPayPct(e.target.value);
                      setSalaryRows((prev) => prev.map((r) => applyStatutoryDeductions(r, Number(pfPercent || 0), Number(esiPercent || 0), Number(esiCeiling || 0), autoPtGujarat, Number(ptTaxPercent || 0), Number(e.target.value || 0))));
                    }}
                    style={{ width: '100%', padding: '5px 7px', borderRadius: '5px', border: '1px solid #86efac', fontSize: '12px', fontWeight: 700, boxSizing: 'border-box' }}
                  />
                </div>

                {Number(ptTaxPercent || 0) <= 0 && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11px', fontWeight: 700, color: '#312e81', cursor: 'pointer', paddingBottom: '5px' }}>
                    <input
                      type="checkbox"
                      checked={autoPtGujarat}
                      onChange={(e) => {
                        setAutoPtGujarat(e.target.checked);
                        setSalaryRows((prev) => prev.map((r) => applyStatutoryDeductions(r, Number(pfPercent || 0), Number(esiPercent || 0), Number(esiCeiling || 0), e.target.checked)));
                      }}
                    />
                    Auto {ded2Label} ({symbol}{ptFixedAmount} &gt; {symbol}{ptMinGross})
                  </label>
                )}
              </div>

              <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '6px' }}>
                  <span style={{ fontSize: '12px', fontWeight: 700, color: '#334155' }}>
                    <Users size={13} style={{ verticalAlign: 'middle' }} /> Unit Workers ({unitWorkers.length} registered in selected unit)
                  </span>
                  <button
                    type="button"
                    onClick={() => setSalaryRows([...salaryRows, { is_new_worker: false, worker_name: '', salary_type: 'MONTHLY', working_days: '', daily_rate: '', gross_amount: '', vacation_pay: '0', pf: '', pt: '', esi: '', advance_deduction: '0', pending_advance: 0, other_deductions: '', payout_mode: 'BANK', account_details: '' }])}
                    style={{ fontSize: '11px', padding: '4px 9px', borderRadius: '5px', border: '1px solid #4f46e5', color: '#4f46e5', background: '#fff', cursor: 'pointer', fontWeight: 700 }}
                  >
                    + Add Worker Row
                  </button>
                </div>

                {salaryRows.map((row, idx) => {
                  const baseGross = computeRowBaseGross(row);
                  const vacPay = Number(row.vacation_pay || 0);
                  const gross = baseGross + vacPay;
                  const totalDed = Number(row.pf || 0) + Number(row.pt || 0) + Number(row.esi || 0) + Number(row.advance_deduction || 0) + Number(row.other_deductions || 0);
                  const net = Math.max(0, gross - totalDed);

                  return (
                    <div key={idx} style={{ border: '1px solid #cbd5e1', background: '#fff', borderRadius: '8px', padding: '10px', marginBottom: '10px' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: salaryRows.length > 1 ? '1.45fr 1fr 0.85fr 1.15fr auto' : '1.45fr 1fr 0.85fr 1.15fr', gap: '8px', marginBottom: '8px', alignItems: 'end' }}>
                        <div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2px' }}>
                            <label style={{ fontSize: '10.5px', fontWeight: 700, color: '#475569' }}>Worker / Staff *</label>
                            <button
                              type="button"
                              onClick={() => {
                                const c = [...salaryRows];
                                c[idx].is_new_worker = !c[idx].is_new_worker;
                                c[idx].worker_name = '';
                                c[idx].pending_advance = 0;
                                c[idx].advance_deduction = '0';
                                setSalaryRows(c);
                              }}
                              style={{ background: 'transparent', border: 'none', color: '#4f46e5', fontSize: '10px', fontWeight: 700, cursor: 'pointer', padding: 0 }}
                            >
                              {row.is_new_worker ? 'Select from List' : '+ New Worker'}
                            </button>
                          </div>

                          {!row.is_new_worker && unitWorkers.length > 0 ? (
                            <select
                              value={row.worker_name}
                              onChange={(e) => {
                                const val = e.target.value;
                                const c = [...salaryRows];
                                if (val === '__NEW__') {
                                  c[idx].is_new_worker = true;
                                  c[idx].worker_name = '';
                                  c[idx].pending_advance = 0;
                                  c[idx].advance_deduction = '0';
                                  setSalaryRows(c);
                                  return;
                                }
                                const found = unitWorkers.find((w) => w.worker_name === val);
                                c[idx].worker_name = val;
                                if (found) {
                                  c[idx].salary_type = found.salary_type || 'MONTHLY';
                                  c[idx].daily_rate = found.daily_rate > 0 ? String(found.daily_rate) : '';
                                  c[idx].gross_amount = found.salary_type === 'MONTHLY' && found.gross_amount > 0 ? String(found.gross_amount) : '';
                                  c[idx].payout_mode = found.payout_mode || 'BANK';
                                  c[idx].account_details = found.account_details || '';
                                  c[idx].pending_advance = found.pending_advance || 0;
                                  c[idx].advance_deduction = found.pending_advance > 0 ? String(found.pending_advance) : '0';
                                  c[idx] = applyStatutoryDeductions(c[idx]);
                                }
                                setSalaryRows(c);
                              }}
                              style={{ width: '100%', padding: '6px 8px', borderRadius: '4px', border: '1px solid #94a3b8', fontSize: '12px', fontWeight: 600, boxSizing: 'border-box', background: '#f8fafc' }}
                            >
                              <option value="">-- Select Unit Worker --</option>
                              {unitWorkers.map((w) => {
                                const alreadyUsed = salaryRows.some(
                                  (other, otherIdx) =>
                                    otherIdx !== idx &&
                                    other.worker_name.trim().toLowerCase() === w.worker_name.trim().toLowerCase()
                                );
                                return (
                                  <option key={w.worker_name} value={w.worker_name} disabled={alreadyUsed}>
                                    {w.worker_name}
                                    {alreadyUsed ? ' (Already in Sheet)' : w.pending_advance > 0 ? ` (Adv: ${symbol}${w.pending_advance})` : ''}
                                  </option>
                                );
                              })}
                              <option value="__NEW__">+ Add New Worker Name...</option>
                            </select>
                          ) : (
                            <input
                              type="text"
                              placeholder="Enter new worker name"
                              value={row.worker_name}
                              onChange={(e) => { const c = [...salaryRows]; c[idx].worker_name = e.target.value; setSalaryRows(c); }}
                              style={{ width: '100%', padding: '6px 8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }}
                            />
                          )}
                        </div>

                        <div>
                          <label style={{ display: 'block', fontSize: '10.5px', fontWeight: 700, color: '#475569', marginBottom: '2px' }}>Pay Basis</label>
                          <select
                            value={row.salary_type}
                            onChange={(e) => {
                              const c = [...salaryRows];
                              c[idx].salary_type = e.target.value as 'MONTHLY' | 'DAILY' | 'HOURLY';
                              c[idx] = applyStatutoryDeductions(c[idx]);
                              setSalaryRows(c);
                            }}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', fontWeight: 700, boxSizing: 'border-box' }}
                          >
                            <option value="MONTHLY">Monthly Salary</option>
                            <option value="DAILY">Per-Day Wages</option>
                            <option value="HOURLY">Hourly Wages (Hrs x Rate)</option>
                          </select>
                        </div>

                        <div>
                          <label style={{ display: 'block', fontSize: '10.5px', fontWeight: 700, color: '#475569', marginBottom: '2px' }}>Payout Mode</label>
                          <select
                            value={row.payout_mode}
                            onChange={(e) => {
                              const c = [...salaryRows];
                              c[idx].payout_mode = e.target.value as 'BANK' | 'UPI' | 'CASH';
                              setSalaryRows(c);
                            }}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', fontWeight: 700, boxSizing: 'border-box', background: row.payout_mode === 'CASH' ? '#fef3c7' : row.payout_mode === 'UPI' ? '#f3e8ff' : '#e0f2fe' }}
                          >
                            <option value="BANK">Bank Transfer</option>
                            <option value="UPI">UPI / Interac</option>
                            <option value="CASH">Cash</option>
                          </select>
                        </div>

                        <div>
                          <label style={{ display: 'block', fontSize: '10.5px', fontWeight: 700, color: '#475569', marginBottom: '2px' }}>
                            {row.payout_mode === 'CASH' ? 'Cash Counter / Note' : row.payout_mode === 'UPI' ? 'UPI ID / Email' : 'Bank A/C / Transit'}
                          </label>
                          <input
                            type="text"
                            placeholder={row.payout_mode === 'CASH' ? 'e.g. Unit Cash Counter' : row.payout_mode === 'UPI' ? 'e.g. name@upi / email' : 'e.g. A/C ...4521'}
                            value={row.account_details}
                            onChange={(e) => { const c = [...salaryRows]; c[idx].account_details = e.target.value; setSalaryRows(c); }}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }}
                          />
                        </div>

                        {salaryRows.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setSalaryRows(salaryRows.filter((_, i) => i !== idx))}
                            style={{ padding: '6px 9px', borderRadius: '4px', border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer' }}
                          >
                            X
                          </button>
                        )}
                      </div>

                      {row.pending_advance > 0 && (
                        <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: '5px', padding: '4px 8px', marginBottom: '7px', fontSize: '11px', color: '#92400e', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span>Pending Worker Advance Balance: <strong>{symbol}{row.pending_advance.toFixed(2)}</strong> (auto-applied to Advance Deduct)</span>
                          <button
                            type="button"
                            onClick={() => { const c = [...salaryRows]; c[idx].advance_deduction = String(row.pending_advance); setSalaryRows(c); }}
                            style={{ background: '#f59e0b', color: '#fff', border: 'none', borderRadius: '4px', padding: '2px 6px', fontSize: '10px', fontWeight: 700, cursor: 'pointer' }}
                          >
                            Deduct Full
                          </button>
                        </div>
                      )}

                      <div style={{ display: 'grid', gridTemplateColumns: row.salary_type === 'MONTHLY' ? 'repeat(6, minmax(0, 1fr))' : 'repeat(7, minmax(0, 1fr))', gap: '7px' }}>
                        {row.salary_type === 'MONTHLY' ? (
                          <div>
                            <label style={{ display: 'block', fontSize: '10px', fontWeight: 700, color: '#334155', marginBottom: '2px' }}>Base Gross ({symbol})</label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              placeholder="0.00"
                              value={row.gross_amount}
                              onChange={(e) => {
                                const c = [...salaryRows];
                                c[idx].gross_amount = e.target.value;
                                c[idx] = applyStatutoryDeductions(c[idx]);
                                setSalaryRows(c);
                              }}
                              style={{ width: '100%', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }}
                            />
                          </div>
                        ) : (
                          <>
                            <div>
                              <label style={{ display: 'block', fontSize: '10px', fontWeight: 700, color: '#334155', marginBottom: '2px' }}>
                                {row.salary_type === 'HOURLY' ? 'Hours' : 'Days'}
                              </label>
                              <input
                                type="number"
                                min="0"
                                step="0.25"
                                placeholder="0"
                                value={row.working_days}
                                onChange={(e) => {
                                  const c = [...salaryRows];
                                  c[idx].working_days = e.target.value;
                                  c[idx] = applyStatutoryDeductions(c[idx]);
                                  setSalaryRows(c);
                                }}
                                style={{ width: '100%', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }}
                              />
                            </div>
                            <div>
                              <label style={{ display: 'block', fontSize: '10px', fontWeight: 700, color: '#334155', marginBottom: '2px' }}>
                                {row.salary_type === 'HOURLY' ? 'Hourly Rate' : 'Daily Rate'}
                              </label>
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                placeholder="0.00"
                                value={row.daily_rate}
                                onChange={(e) => {
                                  const c = [...salaryRows];
                                  c[idx].daily_rate = e.target.value;
                                  c[idx] = applyStatutoryDeductions(c[idx]);
                                  setSalaryRows(c);
                                }}
                                style={{ width: '100%', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }}
                              />
                            </div>
                          </>
                        )}

                        <div>
                          <label style={{ display: 'block', fontSize: '10px', fontWeight: 700, color: '#334155', marginBottom: '2px' }}>{ded1Label} ({pfPercent}%)</label>
                          <input type="number" min="0" step="0.01" placeholder="0" value={row.pf} onChange={(e) => { const c = [...salaryRows]; c[idx].pf = e.target.value; setSalaryRows(c); }} style={{ width: '100%', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }} />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '10px', fontWeight: 700, color: '#334155', marginBottom: '2px' }}>{ded2Label} ({symbol})</label>
                          <input type="number" min="0" step="0.01" placeholder="0" value={row.pt} onChange={(e) => { const c = [...salaryRows]; c[idx].pt = e.target.value; setSalaryRows(c); }} style={{ width: '100%', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }} />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '10px', fontWeight: 700, color: '#334155', marginBottom: '2px' }}>{ded3Label} ({esiPercent}%)</label>
                          <input type="number" min="0" step="0.01" placeholder="0" value={row.esi} onChange={(e) => { const c = [...salaryRows]; c[idx].esi = e.target.value; setSalaryRows(c); }} style={{ width: '100%', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }} />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '10px', fontWeight: 700, color: '#b45309', marginBottom: '2px' }}>Adv. Deduct ({symbol})</label>
                          <input type="number" min="0" step="0.01" placeholder="0" value={row.advance_deduction} onChange={(e) => { const c = [...salaryRows]; c[idx].advance_deduction = e.target.value; setSalaryRows(c); }} style={{ width: '100%', padding: '6px', borderRadius: '4px', border: '1px solid #f59e0b', background: Number(row.advance_deduction || 0) > 0 ? '#fffbeb' : '#fff', fontSize: '12px', fontWeight: 700, boxSizing: 'border-box' }} />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '10px', fontWeight: 700, color: '#334155', marginBottom: '2px' }}>Other Ded.</label>
                          <input type="number" min="0" step="0.01" placeholder="0" value={row.other_deductions} onChange={(e) => { const c = [...salaryRows]; c[idx].other_deductions = e.target.value; setSalaryRows(c); }} style={{ width: '100%', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }} />
                        </div>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '7px', paddingTop: '6px', borderTop: '1px dashed #e2e8f0', fontSize: '12px', color: '#334155', flexWrap: 'wrap', gap: '6px' }}>
                        <span>
                          Total Deductions: <strong style={{ color: '#dc2626' }}>{symbol} {totalDed.toFixed(2)}</strong>
                          {Number(row.advance_deduction || 0) > 0 && (
                            <span style={{ marginLeft: '6px', color: '#b45309', fontWeight: 700 }}>
                              (incl. Adv. Debit: {symbol}{Number(row.advance_deduction).toFixed(2)})
                            </span>
                          )}
                        </span>
                        <span>
                          {vacPay > 0 && <span style={{ color: '#15803d', marginRight: '8px' }}>Vac Pay: +{symbol}{vacPay.toFixed(2)}</span>}
                          Gross: <strong>{symbol} {gross.toFixed(2)}</strong>
                          {'  |  '}Net Pay: <strong style={{ color: '#15803d', fontSize: '13px' }}>{symbol} {net.toFixed(2)}</strong>
                        </span>
                      </div>
                    </div>
                  );
                })}

                {(() => {
                  const rowNet = (r: typeof salaryRows[0]) => {
                    const gross = computeRowBaseGross(r) + Number(r.vacation_pay || 0);
                    return Math.max(0, gross - Number(r.pf || 0) - Number(r.pt || 0) - Number(r.esi || 0) - Number(r.advance_deduction || 0) - Number(r.other_deductions || 0));
                  };
                  const bankTotal = salaryRows.filter((r) => r.payout_mode === 'BANK').reduce((s, r) => s + rowNet(r), 0);
                  const upiTotal = salaryRows.filter((r) => r.payout_mode === 'UPI').reduce((s, r) => s + rowNet(r), 0);
                  const cashTotal = salaryRows.filter((r) => r.payout_mode === 'CASH').reduce((s, r) => s + rowNet(r), 0);
                  const advTotal = salaryRows.reduce((s, r) => s + Number(r.advance_deduction || 0), 0);
                  const grandTotal = bankTotal + upiTotal + cashTotal;
                  return (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginTop: '8px', padding: '8px 10px', background: '#eef2ff', borderRadius: '6px', border: '1px solid #c7d2fe' }}>
                      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', fontSize: '12px', fontWeight: 700 }}>
                        <span style={{ color: '#0369a1' }}>Bank: {symbol}{bankTotal.toFixed(2)}</span>
                        <span style={{ color: '#7c3aed' }}>UPI / Interac: {symbol}{upiTotal.toFixed(2)}</span>
                        <span style={{ color: '#b45309' }}>Cash: {symbol}{cashTotal.toFixed(2)}</span>
                        {advTotal > 0 && <span style={{ color: '#dc2626' }}>Adv. Deducted: {symbol}{advTotal.toFixed(2)}</span>}
                      </div>
                      <div style={{ fontSize: '15px', fontWeight: 800, color: '#312e81' }}>
                        Total Net Salary: {symbol} {grandTotal.toFixed(2)}
                      </div>
                    </div>
                  );
                })()}
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><label style={{ fontSize: '12px', fontWeight: 600 }}>Notes / Bank &amp; Cash Instruction</label><button type="button" onClick={() => setSalDetails('Transfer to worker bank accounts and unit cash')} style={{ fontSize: '10.5px', color: '#0284c7', background: '#e0f2fe', border: '1px solid #bae6fd', borderRadius: '4px', padding: '1px 6px', cursor: 'pointer', fontWeight: 600 }}>Use Example</button></div>
                <input
                  type="text"
                  value={salDetails}
                  onChange={(e) => setSalDetails(e.target.value)}
                  placeholder="e.g. Monthly worker salary & bank/cash payout instruction"
                  style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
                <button type="button" onClick={() => setShowSalaryModal(false)} style={{ padding: '8px 14px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}>Cancel</button>
                {!editingSalaryReqId && (
                  <button
                    type="button"
                    onClick={() => void submitSalarySheet(true)}
                    style={{ padding: '8px 15px', borderRadius: '6px', border: 'none', background: '#059669', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
                    title="Pay directly from your own Division Bank balance"
                  >
                    Pay Directly from Unit Bank
                  </button>
                )}
                <button type="submit" style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#4f46e5', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                  <Send size={13} style={{ verticalAlign: 'middle', marginRight: '4px' }} /> {editingSalaryReqId ? 'Save Updated Salary Sheet' : 'Save Salary Sheet'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: + Expense / Worker Advance / Lumpsum Fund Request */}
      {showExpenseModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200 }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '500px', maxWidth: '95vw', padding: '22px' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '17px', color: expCategory === 'Petty Cash Credit Top-Up Request' ? '#6d28d9' : '#991b1b' }}>
              {expCategory === 'Petty Cash Credit Top-Up Request'
                ? '+ Request Lumpsum Unit Fund (To Unit Bank)'
                : '+ Division Expense / Worker Advance'}
            </h3>
            <form onSubmit={handleSubmitExpense} style={{ display: 'flex', flexDirection: 'column', gap: '11px' }}>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 600 }}>Request / Expense Category *</label>
                <select
                  value={expCategory}
                  onChange={(e) => {
                    setExpCategory(e.target.value);
                    if (e.target.value === 'Petty Cash Credit Top-Up Request') setExpMode('HO_REQUEST');
                  }}
                  style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                >
                  {EXPENSE_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat === 'Petty Cash Credit Top-Up Request' ? 'Lumpsum Unit Fund / Petty Cash Request (To Unit Bank)' : cat}
                    </option>
                  ))}
                </select>
              </div>

              {expCategory === 'Petty Cash Credit Top-Up Request' && (
                <div style={{ background: '#f5f3ff', border: '1px solid #ddd6fe', borderRadius: '7px', padding: '8px 10px', fontSize: '11.5px', color: '#5b21b6' }}>
                  Unit ma month ke operations mate lumpsum amount (e.g. ₹5,00,000) mango. Accounts Dept transfer karsha etle tamari <strong>Unit Bank</strong> ma jama thashe, pachi tame withdraw ke bank transfer freely kari shaksho.
                </div>
              )}

              {expCategory !== 'Petty Cash Credit Top-Up Request' && (
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>Settlement Mode *</label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px', marginTop: '4px' }}>
                    <button
                      type="button"
                      onClick={() => setExpMode('COUNTER_RECEIPT')}
                      style={{
                        padding: '7px 6px', borderRadius: '6px', cursor: 'pointer', fontSize: '11.5px', fontWeight: 700,
                        border: expMode === 'COUNTER_RECEIPT' ? '2px solid #dc2626' : '1px solid #cbd5e1',
                        background: expMode === 'COUNTER_RECEIPT' ? '#fef2f2' : '#fff',
                        color: expMode === 'COUNTER_RECEIPT' ? '#b91c1c' : '#475569',
                      }}
                    >
                      Unit Cash Counter (-)
                    </button>
                    <button
                      type="button"
                      onClick={() => setExpMode('UNIT_BANK_DIRECT' as any)}
                      style={{
                        padding: '7px 6px', borderRadius: '6px', cursor: 'pointer', fontSize: '11.5px', fontWeight: 700,
                        border: (expMode as string) === 'UNIT_BANK_DIRECT' ? '2px solid #059669' : '1px solid #cbd5e1',
                        background: (expMode as string) === 'UNIT_BANK_DIRECT' ? '#ecfdf5' : '#fff',
                        color: (expMode as string) === 'UNIT_BANK_DIRECT' ? '#047857' : '#475569',
                      }}
                    >
                      Unit Bank Direct
                    </button>
                    <button
                      type="button"
                      onClick={() => setExpMode('HO_REQUEST')}
                      style={{
                        padding: '7px 6px', borderRadius: '6px', cursor: 'pointer', fontSize: '11.5px', fontWeight: 700,
                        border: expMode === 'HO_REQUEST' ? '2px solid #4f46e5' : '1px solid #cbd5e1',
                        background: expMode === 'HO_REQUEST' ? '#eef2ff' : '#fff',
                        color: expMode === 'HO_REQUEST' ? '#3730a3' : '#475569',
                      }}
                    >
                      Request from HO
                    </button>
                  </div>
                </div>
              )}

              {expCategory !== 'Petty Cash Credit Top-Up Request' && (
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>Payment Mode</label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '6px', marginTop: '4px' }}>
                    {(['CASH', 'UPI', 'ONLINE', 'CHEQUE'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setExpPaymentMode(mode)}
                        style={{
                          padding: '6px', borderRadius: '5px', cursor: 'pointer', fontSize: '12.5px', fontWeight: 700,
                          border: expPaymentMode === mode ? '2px solid #dc2626' : '1px solid #cbd5e1',
                          background: expPaymentMode === mode ? '#fef2f2' : '#fff',
                          color: expPaymentMode === mode ? '#b91c1c' : '#475569',
                        }}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>Division / Unit *</label>
                  <select
                    value={expUnitId}
                    onChange={(e) => {
                      const nextU = e.target.value;
                      setExpUnitId(nextU);
                      const unitBk = banks.find((b: any) => matchesUnitBank(b, nextU));
                      if (unitBk) setExpBankId(String(unitBk.id));
                    }}
                    disabled={!isHOorAll}
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}
                  >
                    {(expCategory === 'Petty Cash Credit Top-Up Request' ? (divisionUnits.length ? divisionUnits : allUnitsList) : allUnitsList).map((u) => (
                      <option key={u.id} value={String(u.id)}>{u.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>Date *</label>
                  <input type="date" required value={expDate} onChange={(e) => setExpDate(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} />
                </div>
              </div>

              {(expMode as string) === 'UNIT_BANK_DIRECT' && expCategory !== 'Petty Cash Credit Top-Up Request' && (
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>Pay From Unit / HO Bank Account *</label>
                  <select
                    value={expBankId}
                    onChange={(e) => setExpBankId(e.target.value)}
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #10b981', background: '#f0fdf4', marginTop: '4px', fontWeight: 600 }}
                  >
                    {banks.filter((b: any) => matchesUnitBank(b, expUnitId)).map((bk: any) => (
                      <option key={bk.id} value={String(bk.id)}>{formatBankLabel(bk)}</option>
                    ))}
                  </select>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: expCategory === 'Petty Cash Credit Top-Up Request' ? '1fr' : '1.3fr 1fr', gap: '10px' }}>
                {expCategory !== 'Petty Cash Credit Top-Up Request' && (
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 600 }}>
                      {expCategory === 'Worker / Staff Salary Advance' ? 'Worker / Staff Name *' : 'Payee / Vendor Name'}
                    </label>
                    <input
                      type="text"
                      required={expCategory === 'Worker / Staff Salary Advance'}
                      value={expPayee}
                      onChange={(e) => setExpPayee(e.target.value)}
                      placeholder={expCategory === 'Worker / Staff Salary Advance' ? 'Exact worker name (auto-deducted in salary)' : 'e.g. Patel Electric'}
                      style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                    />
                  </div>
                )}
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>
                    {expCategory === 'Petty Cash Credit Top-Up Request' ? `Lumpsum Amount Needed (${symbol}) *` : `Amount (${symbol}) *`}
                  </label>
                  <input type="number" step="0.01" min="0.01" required value={expAmount} onChange={(e) => setExpAmount(e.target.value)} placeholder={expCategory === 'Petty Cash Credit Top-Up Request' ? 'e.g. 500000' : ''} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} />
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><label style={{ fontSize: '12px', fontWeight: 600 }}>{expCategory === 'Petty Cash Credit Top-Up Request' ? 'Purpose / Month Note' : 'Remarks / Bill Ref'}</label><button type="button" onClick={() => setExpNotes(expCategory === 'Petty Cash Credit Top-Up Request' ? '1 Month Lumpsum Petty Cash & Unit Expenses' : 'Advance for medical / Loom maintenance')} style={{ fontSize: '10.5px', color: '#0284c7', background: '#e0f2fe', border: '1px solid #bae6fd', borderRadius: '4px', padding: '1px 6px', cursor: 'pointer', fontWeight: 600 }}>Use Example</button></div>
                <input type="text" value={expNotes} onChange={(e) => setExpNotes(e.target.value)} placeholder={expCategory === 'Petty Cash Credit Top-Up Request' ? 'e.g. Dec 2026 Lumpsum Unit Fund (₹5 Lakhs)' : 'e.g. Advance for medical / Loom maintenance'} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '6px' }}>
                <button type="button" onClick={() => setShowExpenseModal(false)} style={{ padding: '8px 14px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}>Cancel</button>
                <button type="submit" style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: expCategory === 'Petty Cash Credit Top-Up Request' ? '#7c3aed' : '#dc2626', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                  {expMode === 'COUNTER_RECEIPT' && expCategory !== 'Petty Cash Credit Top-Up Request' ? 'Settle & Record (-)' : (expMode as string) === 'UNIT_BANK_DIRECT' && expCategory !== 'Petty Cash Credit Top-Up Request' ? 'Pay Directly from Unit Bank' : expCategory === 'Petty Cash Credit Top-Up Request' ? 'Send Lumpsum Fund Request' : 'Send Request to HO'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: Cash & Bank Transfer */}
      {showCashBankModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200 }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '500px', maxWidth: '95vw', padding: '22px' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '17px', color: '#065f46' }}>Cash &amp; Bank Transfer (Division Treasury)</h3>
            <form onSubmit={handleSubmitCashBank} style={{ display: 'flex', flexDirection: 'column', gap: '11px' }}>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 600 }}>Transaction Type *</label>
                <select
                  value={cbAction}
                  onChange={(e) => {
                    const nextAct = e.target.value as any;
                    setCbAction(nextAct);
                    if (nextAct === 'HO_ALLOCATION') {
                      const nextDiv = String(divisionUnits[0]?.id || cbUnitId);
                      setCbUnitId(nextDiv);
                      const hoBk = banks.find((b: any) => !b.unit_id || String(b.unit_name || '').toLowerCase().includes('head office')) || visibleBanks[0];
                      if (hoBk) setCbFromBankId(String(hoBk.id));
                    } else if (nextAct === 'BANK_WITHDRAWAL' || nextAct === 'CASH_DEPOSIT') {
                      const unitBk = banks.find((b: any) => matchesUnitBank(b, cbUnitId)) || visibleBanks[0];
                      if (unitBk) setCbFromBankId(String(unitBk.id));
                    }
                  }}
                  style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}
                >
                  <option value="BANK_WITHDRAWAL">Bank Cash Withdrawal to Counter (+)</option>
                  <option value="CASH_DEPOSIT">Deposit Counter Cash Back to Bank (-)</option>
                  {isHOorAll && <option value="HO_ALLOCATION">Head Office Direct Cash Allocation (+)</option>}
                  {isHOorAll && <option value="BANK_TO_BANK">HO Bank to Division Bank Transfer</option>}
                </select>
              </div>

              {cbAction !== 'BANK_TO_BANK' && (
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>Division / Unit *</label>
                  <select
                    value={cbUnitId}
                    onChange={(e) => {
                      const nextU = e.target.value;
                      setCbUnitId(nextU);
                      if (cbAction !== 'HO_ALLOCATION') {
                        const unitBk = banks.find((b: any) => matchesUnitBank(b, nextU));
                        if (unitBk) setCbFromBankId(String(unitBk.id));
                      }
                    }}
                    disabled={!isHOorAll}
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}
                  >
                    {(cbAction === 'HO_ALLOCATION' ? (divisionUnits.length ? divisionUnits : allUnitsList) : allUnitsList).map((u) => (
                      <option key={u.id} value={String(u.id)}>{u.name}</option>
                    ))}
                  </select>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: cbAction === 'BANK_TO_BANK' ? '1fr 1fr' : '1fr', gap: '10px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>
                    {cbAction === 'CASH_DEPOSIT' ? 'Deposit To Bank *' : cbAction === 'BANK_TO_BANK' ? 'From HO Bank *' : 'Division / HO Bank Account *'}
                  </label>
                  <select value={cbFromBankId} onChange={(e) => setCbFromBankId(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}>
                    {((cbAction === 'BANK_WITHDRAWAL' || cbAction === 'CASH_DEPOSIT')
                      ? (banks.some((b: any) => matchesUnitBank(b, cbUnitId)) ? banks.filter((b: any) => matchesUnitBank(b, cbUnitId)) : visibleBanks)
                      : visibleBanks
                    ).map((bk: any) => (
                      <option key={bk.id} value={String(bk.id)}>{formatBankLabel(bk)}</option>
                    ))}
                  </select>
                </div>
                {cbAction === 'BANK_TO_BANK' && (
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: 600 }}>To Division Bank *</label>
                    <select value={cbToBankId} onChange={(e) => setCbToBankId(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}>
                      {banks.map((bk: any) => (
                        <option key={bk.id} value={String(bk.id)}>{formatBankLabel(bk)}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>Date *</label>
                  <input type="date" required value={cbDate} onChange={(e) => setCbDate(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>Amount ({symbol}) *</label>
                  <input type="number" step="0.01" min="0.01" required value={cbAmount} onChange={(e) => setCbAmount(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} />
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><label style={{ fontSize: '12px', fontWeight: 600 }}>Remarks / Cheque / Ref No.</label><button type="button" onClick={() => setCbRemarks('Cash withdrawn for salary & worker advances')} style={{ fontSize: '10.5px', color: '#0284c7', background: '#e0f2fe', border: '1px solid #bae6fd', borderRadius: '4px', padding: '1px 6px', cursor: 'pointer', fontWeight: 600 }}>Use Example</button></div>
                <input type="text" value={cbRemarks} onChange={(e) => setCbRemarks(e.target.value)} placeholder="e.g. Cash withdrawn for salary & worker advances" style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '6px' }}>
                <button type="button" onClick={() => setShowCashBankModal(false)} style={{ padding: '8px 14px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}>Cancel</button>
                <button type="submit" style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#059669', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                  <ArrowUpCircle size={13} style={{ verticalAlign: 'middle', marginRight: '4px' }} /> Save Entry
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: Scrap Cash (+) */}
      {showScrapModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200 }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '440px', maxWidth: '95vw', padding: '22px' }}>
            <h3 style={{ margin: '0 0 14px 0', fontSize: '17px', color: '#0369a1' }}>+ Scrap / Waste Cash Receipt (+)</h3>
            <form onSubmit={handleSubmitScrap} style={{ display: 'flex', flexDirection: 'column', gap: '11px' }}>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 600 }}>Division / Unit *</label>
                <select value={scrapUnitId} onChange={(e) => setScrapUnitId(e.target.value)} disabled={!isHOorAll} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}>
                  {(allUnitsList.length ? allUnitsList : divisionUnits).map((u) => <option key={u.id} value={String(u.id)}>{u.name}</option>)}
                </select>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>Date *</label>
                  <input type="date" required value={scrapDate} onChange={(e) => setScrapDate(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: 600 }}>Cash Amount ({symbol}) *</label>
                  <input type="number" step="0.01" min="0.01" required value={scrapAmount} onChange={(e) => setScrapAmount(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} />
                </div>
              </div>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 600 }}>Scrap Buyer Name</label>
                <input type="text" value={scrapBuyer} onChange={(e) => setScrapBuyer(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 600 }}>Scrap Material Details</label>
                <input type="text" value={scrapDesc} onChange={(e) => setScrapDesc(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '6px' }}>
                <button type="button" onClick={() => setShowScrapModal(false)} style={{ padding: '8px 14px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}>Cancel</button>
                <button type="submit" style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>Save Scrap Cash (+)</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* A4 Slip Print Modal */}
      {printSlips.length > 0 && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1300 }}>
          <div style={{ background: '#fff', borderRadius: '10px', width: '780px', maxWidth: '96vw', padding: '18px', maxHeight: '92vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
              <strong>A4 Print Preview — {printHeaderTitle}</strong>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                <button type="button" onClick={() => setPrintLayout('SINGLE_ALL' as any)} style={{ padding: '5px 9px', borderRadius: '5px', border: '1px solid #cbd5e1', background: (printLayout as any) === 'SINGLE_ALL' ? '#0f172a' : '#fff', color: (printLayout as any) === 'SINGLE_ALL' ? '#fff' : '#0f172a', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer' }}>Single (1x)</button>
                <button type="button" onClick={() => setPrintLayout('THREE_PART_A4')} style={{ padding: '5px 9px', borderRadius: '5px', border: '1px solid #cbd5e1', background: printLayout === 'THREE_PART_A4' ? '#0f172a' : '#fff', color: printLayout === 'THREE_PART_A4' ? '#fff' : '#0f172a', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer' }}>3-Part A4</button>
                <button type="button" onClick={() => setPrintLayout('ORIG_DUP_HALF')} style={{ padding: '5px 9px', borderRadius: '5px', border: '1px solid #cbd5e1', background: printLayout === 'ORIG_DUP_HALF' ? '#0f172a' : '#fff', color: printLayout === 'ORIG_DUP_HALF' ? '#fff' : '#0f172a', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer' }}>Orig + Dup</button>
                <button type="button" onClick={() => {
  const expanded = printSlips.flatMap((sl: any, i: number) =>
    printLayout === 'THREE_PART_A4'
      ? [
          { ...sl, copyLabel: 'ORIGINAL' },
          { ...sl, copyLabel: 'DUPLICATE' },
          { ...sl, copyLabel: 'ACCOUNTS' },
        ]
      : printLayout === 'ORIG_DUP_HALF'
      ? [
          { ...sl, copyLabel: 'ORIGINAL' },
          { ...sl, copyLabel: 'DUPLICATE' },
        ]
      : [{ ...sl, copyLabel: 'SLIP #' + (i + 1) }]
  );
  printSlipsA4ThreePerPage(expanded.map((sl: any, i: number) => ({
    slipNumber: (sl.voucher_no || String(i + 1)) + (sl.copyLabel && sl.copyLabel.indexOf('SLIP') !== 0 ? ' (' + sl.copyLabel + ')' : ''),
    date: sl.posting_date || "",
    partyName: sl.party_or_bank || "",
    description: sl.title || "",
    amount: Number(sl.amount || 0),
    paymentMode: sl.payout_mode || "BANK",
    remarks: sl.remarks || "",
    companyName: activeCompany?.name || "TallyBIZ ERP",
    companySubtitle: sl.unit_name || "Division"
  })), { documentTitle: printHeaderTitle, defaultCompanyName: activeCompany?.name || "TallyBIZ ERP" });
}} style={{ padding: '5px 12px', borderRadius: '5px', border: 'none', background: '#16a34a', color: '#fff', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}>Print Now</button>
                <button type="button" onClick={() => setPrintSlips([])} style={{ padding: '5px 10px', borderRadius: '5px', border: '1px solid #cbd5e1', background: '#fff', fontSize: '12px', cursor: 'pointer' }}>Close</button>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {printSlips.flatMap((sl: any, i: number) =>
                printLayout === 'THREE_PART_A4'
                  ? [
                      { sl, t: 'SLIP #' + (i + 1) + ' • PART 1: ORIGINAL' },
                      { sl, t: 'SLIP #' + (i + 1) + ' • PART 2: DUPLICATE' },
                      { sl, t: 'SLIP #' + (i + 1) + ' • PART 3: ACCOUNTS' },
                    ]
                  : printLayout === 'ORIG_DUP_HALF'
                  ? [
                      { sl, t: 'SLIP #' + (i + 1) + ' • COPY 1: ORIGINAL' },
                      { sl, t: 'SLIP #' + (i + 1) + ' • COPY 2: DUPLICATE' },
                    ]
                  : [{ sl, t: 'SLIP #' + (i + 1) + ' • ' + (sl.payout_mode || 'BANK') }]
              ).map(({ sl, t }, idx) => (
  <div key={idx} style={{ border: "1.5px solid #0f172a", borderRadius: "6px", padding: "12px 15px", fontSize: "13px" }}>
    <div style={{ display: "flex", justifyContent: "space-between", borderBottom: "1px solid #cbd5e1", paddingBottom: "4px", marginBottom: "6px" }}>
      <strong>{activeCompany?.name || "TallyBIZ ERP"} ({sl.unit_name || "Division"})</strong>
      <span style={{ fontSize: "11px", fontWeight: 700 }}>{t}</span>
    </div>
    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "4px" }}>
      <span><strong>Slip:</strong> {sl.voucher_no}</span><span><strong>Date:</strong> {sl.posting_date}</span><span><strong>Mode:</strong> {sl.payout_mode}</span>
    </div>
    <div><strong>Payee:</strong> {sl.party_or_bank} — {sl.title}</div>
    <div style={{ marginTop: "6px", padding: "6px 8px", background: "#f8fafc", borderRadius: "4px" }}>
      <strong>Net: ₹{Number(sl.amount || 0).toFixed(2)}</strong> ({numberToIndianRupeesWords(Number(sl.amount || 0))})
    </div>
  </div>
))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
