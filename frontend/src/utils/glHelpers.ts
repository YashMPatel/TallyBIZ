import type { GLEntryRow, PurchaseInvoice, SalesInvoice } from '../types/erp';

export interface TreasurySplit {
  workerBankPayout: number;
  unitCashWithdrawal: number;
  surplusUnitBankBalance: number;
}

export function getTreasurySplit(request: any): TreasurySplit {
  const lineItems = Array.isArray(request?.line_items) ? request.line_items : [];
  const requestedTotal = lineItems.reduce(
    (sum: number, item: any) =>
      sum + Number(item?.amount ?? item?.net_amount ?? item?.net_salary ?? 0),
    0,
  );
  const salaryTotal = requestedTotal > 0
    ? requestedTotal
    : Number(request?.amount ?? request?.total_amount ?? 0);
  const cashWithdrawal = lineItems
    .filter((item: any) =>
      String(item?.payout_mode ?? item?.payment_mode ?? item?.mode ?? '').toUpperCase() === 'CASH',
    )
    .reduce(
      (sum: number, item: any) =>
        sum + Number(item?.amount ?? item?.net_amount ?? item?.net_salary ?? 0),
      0,
    );
  const transferAmount = Number(request?.transfer_amount ?? request?.total_amount ?? request?.amount ?? 0);
  return {
    workerBankPayout: Math.max(0, Number((salaryTotal - cashWithdrawal).toFixed(2))),
    unitCashWithdrawal: Number(cashWithdrawal.toFixed(2)),
    surplusUnitBankBalance: Math.max(0, Number((transferAmount - salaryTotal).toFixed(2))),
  };
}

export function formatTreasurySplit(request: any): string {
  const split = getTreasurySplit(request);
  return `Worker Bank/UPI Payout: ₹${split.workerBankPayout.toFixed(2)}, Unit Cash Withdrawal: ₹${split.unitCashWithdrawal.toFixed(2)}, Surplus Unit Bank Balance: ₹${split.surplusUnitBankBalance.toFixed(2)}.`;
}

export function exactAccountMatch(accountName: string, filterName: string): boolean {
  return accountName.replace(/[\s\u00A0]+/g, ' ').trim().toLowerCase() === filterName.replace(/[\s\u00A0]+/g, ' ').trim().toLowerCase();
}

export function normalizePartyKey(name: unknown): string {
  return String(name || '').replace(/[\s\u00A0]+/g, ' ').trim().toLowerCase();
}

const DIVISION_OUTFLOW_VOUCHERS = new Set([
  'request settlement',
  'salary payout',
  'counter receipt',
  'payment entry',
  'asset purchase',
  'bank cash withdrawal',
  'cash deposit to bank',
]);

const DIVISION_INFLOW_VOUCHERS = new Set([
  'payment entry',
  'cash received voucher',
  'bank cash withdrawal',
  'cash deposit to bank',
]);

export function isDivisionPaymentOutflowRow(row: GLEntryRow, divisionName: string): boolean {
  const unitName = normalizePartyKey((row as any).division_name || (row as any).unit_name || '');
  if (!unitName || unitName !== normalizePartyKey(divisionName)) return false;
  const vType = String(row.voucher_type || '').trim().toLowerCase();
  const acct = String(row.account || '').trim().toLowerCase();
  const isBankOrCash = acct.startsWith('bank') || acct.startsWith('cash') || acct === 'unit petty cash';
  if (!isBankOrCash) return false;
  if (Number(row.credit || 0) > 0 && DIVISION_OUTFLOW_VOUCHERS.has(vType)) return true;
  if (Number(row.debit || 0) > 0 && DIVISION_INFLOW_VOUCHERS.has(vType)) return true;
  return false;
}

export function getDivisionStatementRows(entries: GLEntryRow[], divisionName: string): GLEntryRow[] {
  const divKey = normalizePartyKey(divisionName);
  const directPartyRows = entries.filter((g) => normalizePartyKey(g.party) === divKey);
  const existingVouchers = new Set(
    directPartyRows.map(
      (g) => `${String(g.voucher_type || '').trim().toLowerCase()}|${String(g.voucher_no || '').trim().toLowerCase()}`,
    ),
  );
  const paymentRows = entries.filter((g) => {
    if (normalizePartyKey(g.party) === divKey) return false;
    if (!isDivisionPaymentOutflowRow(g, divisionName)) return false;
    const vKey = `${String(g.voucher_type || '').trim().toLowerCase()}|${String(g.voucher_no || '').trim().toLowerCase()}`;
    return !existingVouchers.has(vKey);
  });
  return [...directPartyRows, ...paymentRows];
}

export function buildSalaryRequestLedgerRows(requests: unknown[]): GLEntryRow[] {
  const rows: GLEntryRow[] = [];
  const currency = localStorage.getItem('active_company_symbol') || '₹';
  requests.forEach((value, requestIndex) => {
    if (!value || typeof value !== 'object') return;
    const request = value as Record<string, unknown>;
    if (String(request.request_type || '').toUpperCase() !== 'SALARY') return;
    const reqStatus = String(request.status || '').toUpperCase();
    if (reqStatus === 'REJECTED') return;
    const lineItems = Array.isArray(request.line_items) ? request.line_items : [];
    const requestNumber = String(request.request_no || `REQ-${String(request.id || requestIndex + 1).padStart(4, '0')}`);
    const postingDate = String(request.posting_date || request.created_at || '').slice(0, 10);
    const unitName = String(request.from_unit_name || request.unit_name || request.division_name || '').trim();

    lineItems.forEach((lineValue, lineIndex) => {
      if (!lineValue || typeof lineValue !== 'object') return;
      const line = lineValue as Record<string, unknown>;
      const workerName = String(
        line.worker_name || line.employee_name || line.payee_name || line.item_name || line.name || '',
      ).trim();
      if (!workerName) return;

      const isPaid = Boolean(line.is_paid) || reqStatus === 'COMPLETED_PAID' || reqStatus === 'CLOSED';
      const pf = Number(line.pf ?? line.pf_deduction ?? 0);
      const pt = Number(line.pt ?? line.pt_deduction ?? 0);
      const esi = Number(line.esi ?? line.esi_deduction ?? 0);
      const adv = Number(line.advance_deduction ?? 0);
      const oth = Number(line.other_deductions ?? 0);
      const net = Number(line.amount ?? line.net_amount ?? line.net_salary ?? 0);
      const grossRaw = Number(line.gross_amount ?? line.gross_salary ?? 0);
      const gross = grossRaw > 0 ? grossRaw : net + pf + pt + esi + adv + oth;
      const d1Label = String(line.ded1_label || 'PF');
      const d2Label = String(line.ded2_label || 'PT');
      const d3Label = String(line.ded3_label || 'ESI');
      const otherCut = Number((pf + esi + adv + oth).toFixed(2));
      const dedParts: string[] = [];
      if (pf > 0) dedParts.push(`${d1Label} ${currency}${pf.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
      if (esi > 0) dedParts.push(`${d3Label} ${currency}${esi.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
      if (adv > 0) dedParts.push(`Adv ${currency}${adv.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
      if (oth > 0) dedParts.push(`Other ${currency}${oth.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

      const payoutMode = String(line.payout_label || line.payout_mode || line.payment_mode || 'Bank Transfer').trim();
      const accountDetails = String(line.account_details || '').trim();
      const payoutDetails = accountDetails && !payoutMode.toLowerCase().includes(accountDetails.toLowerCase())
        ? `${payoutMode} (${accountDetails})`
        : payoutMode;
      const netText = net.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

      rows.push({
        id: 900000 + Number(request.id || requestIndex + 1) * 100 + lineIndex,
        posting_date: postingDate,
        voucher_type: 'Salary Sheet',
        voucher_no: requestNumber,
        account: 'Salaries Payable',
        party_type: 'Employee',
        party: workerName,
        against: 'Salaries & Wages',
        remarks: `${String(request.title || 'Worker Salary Sheet')} • Net ${currency}${netText} • ${payoutDetails}`,
        gross_amount: gross,
        tax_amount: pt,
        tax_label: pt > 0 ? d2Label : '',
        deduction_amount: otherCut,
        deduction_details: dedParts.join(' • '),
        net_amount: net,
        payment_status: isPaid ? 'PAID' : 'UNPAID',
        debit: 0,
        credit: net,
        balance: -net,
        unit_id: Number(request.from_unit_id || 0) || undefined,
        unit_name: unitName || 'Unassigned',
        division_name: unitName || 'Unassigned',
      });
    });
  });
  return rows;
}

export function mergeUniqueSalaryLedgerRows(realEntries: GLEntryRow[], syntheticSalaryRows: GLEntryRow[]): GLEntryRow[] {
  const fallbackRows = syntheticSalaryRows.filter((fallback) => !realEntries.some((entry) =>
    normalizePartyKey(entry.voucher_no) === normalizePartyKey(fallback.voucher_no) &&
    normalizePartyKey(entry.party) === normalizePartyKey(fallback.party) &&
    String(entry.account || '').trim().toLowerCase() === 'salaries payable',
  ));
  return [...realEntries, ...fallbackRows];
}

export function formatSalaryGlParticulars(row: GLEntryRow): string {
  const remarks = String(row.remarks || '').trim();
  if (!remarks || !String(row.account || '').toLowerCase().includes('salaries payable')) {
    return remarks;
  }
  if (/•\s*Net\s+/i.test(remarks)) return remarks;

  const title = remarks.split(/\s*\|\s*Gross\s+/i)[0].trim() || 'Worker Salary Sheet';
  const modeMatch = remarks.match(/(?:Payout\s+)?\b(UPI|BANK|CASH)\b(?:\s*\(([^)]*)\))?/i);
  const amount = Math.abs(Number(row.credit || row.debit || 0));
  const currency = localStorage.getItem('active_company_symbol') || '₹';
  const amountText = amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const payoutDetails = modeMatch
    ? `${modeMatch[1].toUpperCase()}${modeMatch[2] ? ` (${modeMatch[2].trim()})` : ''}`
    : '';
  return `${title} • Net ${currency}${amountText}${payoutDetails ? ` • ${payoutDetails}` : ''}`;
}

export function isEmployeeLedgerRow(row: GLEntryRow): boolean {
  const partyType = String(row.party_type || '').toLowerCase();
  const account = String(row.account || '').toLowerCase();
  const voucher = String(row.voucher_type || '').toLowerCase();
  const remarks = String(row.remarks || '').toLowerCase();
  return (
    partyType.includes('employee') ||
    partyType.includes('worker') ||
    partyType.includes('staff') ||
    account.includes('salary') ||
    account.includes('wage') ||
    account.includes('worker advance') ||
    account.includes('staff advance') ||
    voucher.includes('salary') ||
    remarks.includes('salary sheet') ||
    remarks.includes('worker salary')
  );
}

export function getStaffLedgerBalance(rows: GLEntryRow[]): number {
  return rows.reduce((balance, row) => {
    const account = String(row.account || '').trim().toLowerCase();
    if (
      account !== 'salaries payable' &&
      account !== 'worker advances' &&
      account !== 'staff advances' &&
      account !== 'worker advance'
    ) {
      return balance;
    }
    return balance + Number(row.debit || 0) - Number(row.credit || 0);
  }, 0);
}

export interface StatementVoucherGroup {
  vKey: string;
  posting_date: string;
  voucher_type: string;
  voucher_no: string;
  party: string;
  unitLabel: string;
  rows: GLEntryRow[];
  primaryDr: number;
  primaryCr: number;
  grossAmt: number;
  netAmt: number;
  taxAmt: number;
  taxLabel: string;
  deductionAmt: number;
  deductionDetails: string;
  paymentStatus: string;
  closingBal: number;
  summaryText: string;
}

export interface StatementBuildResult {
  groups: StatementVoucherGroup[];
  totals: {
    gross: number;
    tax: number;
    deduction: number;
    debit: number;
    credit: number;
    closing: number;
  };
  monthlySummary: { month: string; plus: number; minus: number; count: number }[];
}

export function buildStatementVoucherGroups(
  entries: GLEntryRow[],
  invoices: SalesInvoice[] = [],
  purchases: PurchaseInvoice[] = [],
  symbol = '₹',
  activeAccountFilter = 'all',
): StatementBuildResult {
  // Sort chronologically first so running balances are computed oldest -> newest.
  const chrono = [...entries].sort(
    (a, b) => String(a.posting_date || '').localeCompare(String(b.posting_date || '')) || (Number(a.id || 0) - Number(b.id || 0)),
  );

  const extractDocTax = (doc: any) => {
    const total = Number(doc.grand_total ?? doc.total_amount ?? 0);
    let net = Number(doc.net_total ?? doc.amount ?? doc.net_amount ?? 0);
    let tax = Number(doc.tax_amount ?? 0);
    const items = Array.isArray(doc.items) ? doc.items : [];
    const itemDisc = items.reduce((s: number, it: any) => s + Number(it?.discount_amount || 0), 0);
    const adj = Number(doc.adjustment || 0);
    const negAdj = adj < 0 ? Math.abs(adj) : 0;
    if (net <= 0 && total > 0 && tax > 0) net = Number((total - tax).toFixed(2));
    if (tax <= 0 && total > 0 && net > 0) tax = Number((total - net).toFixed(2));
    return { net, tax, total, disc: itemDisc + negAdj };
  };

  const salesTaxMap = new Map<string, { net: number; tax: number; total: number; disc: number }>();
  const salesFallbackMap = new Map<string, { net: number; tax: number; total: number; disc: number }>();
  invoices.forEach((inv) => {
    const parsed = extractDocTax(inv);
    const k = String(inv.invoice_number || '').replace(/^#/, '').trim().toLowerCase();
    if (k) salesTaxMap.set(k, parsed);
    const fb = `${String(inv.customer_name || '').trim().toLowerCase()}|${inv.posting_date}|${parsed.total.toFixed(2)}`;
    salesFallbackMap.set(fb, parsed);
  });

  const purchTaxMap = new Map<string, { net: number; tax: number; total: number; disc: number }>();
  const purchFallbackMap = new Map<string, { net: number; tax: number; total: number; disc: number }>();
  purchases.forEach((pur) => {
    const parsed = extractDocTax(pur);
    const k = String(pur.bill_number || '').replace(/^#/, '').trim().toLowerCase();
    if (k) purchTaxMap.set(k, parsed);
    const fb = `${String(pur.supplier_name || '').trim().toLowerCase()}|${pur.posting_date}|${parsed.total.toFixed(2)}`;
    purchFallbackMap.set(fb, parsed);
  });

  // Track which Salary Sheet voucher_no + party already have a Salary Payout in the entries.
  const paidSalaryKeys = new Set<string>();
  for (const r of chrono) {
    if (String(r.voucher_type || '').trim().toLowerCase() === 'salary payout') {
      paidSalaryKeys.add(`${String(r.voucher_no || '').trim().toLowerCase()}|${String(r.party || '').trim().toLowerCase()}`);
    }
  }

  const chronoGroups: StatementVoucherGroup[] = [];
  const gMap = new Map<string, StatementVoucherGroup>();

  for (const r of chrono) {
    const vKey = `${r.posting_date}|${r.voucher_type}|${r.voucher_no}|${r.party || ''}|${(r as any).division_name || (r as any).unit_name || ''}`;
    let grp = gMap.get(vKey);
    if (!grp) {
      grp = {
        vKey,
        posting_date: r.posting_date,
        voucher_type: r.voucher_type,
        voucher_no: r.voucher_no,
        party: r.party || '-',
        unitLabel: String((r as any).division_name || (r as any).unit_name || '').trim(),
        rows: [],
        primaryDr: 0,
        primaryCr: 0,
        grossAmt: 0,
        netAmt: 0,
        taxAmt: 0,
        taxLabel: '',
        deductionAmt: 0,
        deductionDetails: '',
        paymentStatus: '',
        closingBal: 0,
        summaryText: '',
      };
      gMap.set(vKey, grp);
      chronoGroups.push(grp);
    }
    grp.rows.push(r);
  }

  const acctFilterLower = String(activeAccountFilter || 'all').trim().toLowerCase();
  const isSpecificAccount = acctFilterLower !== 'all' && acctFilterLower !== 'debtors' && acctFilterLower !== 'creditors';

  let runBal = 0;
  let totalGross = 0;
  let totalTax = 0;
  let totalDed = 0;
  let totalDr = 0;
  let totalCr = 0;
  const monthMap = new Map<string, { month: string; plus: number; minus: number; count: number }>();

  for (const grp of chronoGroups) {
    const vTypeLower = String(grp.voucher_type || '').toLowerCase();
    const partyLine = grp.rows.find((x) => ['debtors', 'creditors'].includes((x.account || '').trim().toLowerCase()));
    const salaryPayableLine = grp.rows.find((x) => String(x.account || '').trim().toLowerCase() === 'salaries payable');
    const bankOrCashLine = grp.rows.find((x) => {
      const a = String(x.account || '').toLowerCase();
      return a.includes('bank') || a.includes('cash');
    });

    if (salaryPayableLine && !isSpecificAccount) {
      grp.primaryDr = Number(salaryPayableLine.debit || 0);
      grp.primaryCr = Number(salaryPayableLine.credit || 0);
      grp.summaryText = `${salaryPayableLine.account} — ${formatSalaryGlParticulars(salaryPayableLine)}`;
    } else if (partyLine && grp.rows.length > 1) {
      grp.primaryDr = Number(partyLine.debit || 0);
      grp.primaryCr = Number(partyLine.credit || 0);
      grp.summaryText = partyLine.remarks || `${grp.voucher_type} #${grp.voucher_no}`;
    } else if (vTypeLower.includes('payment entry') && grp.rows.length > 1 && bankOrCashLine && isSpecificAccount) {
      const matchedAcctRow = grp.rows.find((x) => exactAccountMatch(x.account || '', activeAccountFilter)) || grp.rows[0];
      grp.primaryDr = Number(matchedAcctRow.debit || 0);
      grp.primaryCr = Number(matchedAcctRow.credit || 0);
      grp.summaryText = matchedAcctRow.remarks || `${grp.voucher_type} #${grp.voucher_no}`;
    } else if (grp.rows.length > 1 && vTypeLower.includes('counter receipt') && !isSpecificAccount) {
      const expLine = grp.rows.find((x) => (x.account || '').toLowerCase() !== 'unit petty cash') || grp.rows[0];
      grp.primaryDr = Number(expLine.debit || 0);
      grp.primaryCr = Number(expLine.credit || 0);
      grp.summaryText = expLine.remarks || `${expLine.account}`;
    } else {
      grp.primaryDr = grp.rows.reduce((s, x) => s + Number(x.debit || 0), 0);
      grp.primaryCr = grp.rows.reduce((s, x) => s + Number(x.credit || 0), 0);
      const firstRem = grp.rows.find((x) => x.remarks)?.remarks || grp.rows[0]?.account || '';
      grp.summaryText = grp.rows.length > 1 ? `${firstRem} (${grp.rows.length} lines)` : firstRem;
    }

    const rowGrossDrCr = grp.primaryDr > 0 ? grp.primaryDr : grp.primaryCr;

    // Extract breakdown from backend-enriched rows first, then fallback to doc lookup / remarks parsing.
    const enrichedRow = grp.rows.find((x) =>
      Number(x.gross_amount || 0) > 0 || Number(x.tax_amount || 0) > 0 || Number(x.deduction_amount || 0) > 0 || Boolean(x.payment_status)
    ) || grp.rows[0];

    let grossVal = Number(enrichedRow?.gross_amount || 0);
    let netVal = Number(enrichedRow?.net_amount || 0);
    let taxVal = Number(enrichedRow?.tax_amount || 0);
    let taxLbl = String(enrichedRow?.tax_label || '');
    let dedVal = Number(enrichedRow?.deduction_amount || 0);
    let dedDtls = String(enrichedRow?.deduction_details || '');
    let payStat = String(enrichedRow?.payment_status || '');

    // Check GL sibling GST / Sales / Purchase lines if backend enrichment wasn't present
    const gstLine = grp.rows.find((x) => (x.account || '').toLowerCase().includes('gst'));
    const baseLine = grp.rows.find((x) => ['sales income', 'sales income (taxable)', 'job work income', 'purchases', 'purchases (taxable)'].includes((x.account || '').toLowerCase()));
    if (taxVal <= 0 && gstLine) {
      taxVal = Number(gstLine.debit || 0) + Number(gstLine.credit || 0);
      taxLbl = 'GST';
    }
    if (netVal <= 0 && baseLine) {
      netVal = Number(baseLine.debit || 0) + Number(baseLine.credit || 0);
    }

    // Lookup Sales / Purchase invoice docs when needed
    const vNoKey = String(grp.voucher_no || '').replace(/^#/, '').trim().toLowerCase();
    const amtForFb = Number(rowGrossDrCr).toFixed(2);
    const fbKey = `${String(grp.party || '').trim().toLowerCase()}|${grp.posting_date}|${amtForFb}`;
    const matchedDoc = vTypeLower.includes('sales')
      ? (salesTaxMap.get(vNoKey) || salesFallbackMap.get(fbKey))
      : vTypeLower.includes('purchase')
        ? (purchTaxMap.get(vNoKey) || purchFallbackMap.get(fbKey))
        : (salesTaxMap.get(vNoKey) || purchTaxMap.get(vNoKey) || salesFallbackMap.get(fbKey) || purchFallbackMap.get(fbKey));

    if ((taxVal <= 0 || grossVal <= 0) && matchedDoc && (matchedDoc.total <= 0 || Math.abs(matchedDoc.total - rowGrossDrCr) < 1)) {
      if (matchedDoc.net > 0 || matchedDoc.tax > 0) {
        netVal = matchedDoc.net;
        taxVal = matchedDoc.tax;
        if (!taxLbl && taxVal > 0) taxLbl = 'GST';
        if (dedVal <= 0 && matchedDoc.disc > 0) {
          dedVal = matchedDoc.disc;
          if (!dedDtls) dedDtls = `Disc ${symbol}${dedVal.toFixed(2)}`;
        }
        if (grossVal <= 0) grossVal = Number((netVal + dedVal).toFixed(2));
      } else if (matchedDoc.total > 0) {
        netVal = Number((matchedDoc.total / 1.18).toFixed(2));
        taxVal = Number((matchedDoc.total - netVal).toFixed(2));
        taxLbl = 'GST';
        if (grossVal <= 0) grossVal = netVal;
      }
    }

    // Salary Sheet GL lines breakdown fallback (parse from sibling GL rows if needed)
    if (vTypeLower === 'salary sheet') {
      const wageRow = grp.rows.find((x) => (x.account || '').toLowerCase() === 'salaries & wages');
      const pfRow = grp.rows.find((x) => (x.account || '').toLowerCase() === 'pf payable');
      const ptRow = grp.rows.find((x) => (x.account || '').toLowerCase() === 'pt payable');
      const esiRow = grp.rows.find((x) => (x.account || '').toLowerCase() === 'esi payable');
      const advRow = grp.rows.find((x) => (x.account || '').toLowerCase() === 'worker advances');
      const othRow = grp.rows.find((x) => (x.account || '').toLowerCase() === 'other payroll deductions payable');
      if (grossVal <= 0 && wageRow) grossVal = Number(wageRow.debit || 0);
      if (taxVal <= 0 && ptRow) {
        taxVal = Number(ptRow.credit || 0);
        if (taxVal > 0) taxLbl = 'PT';
      }
      const pfA = pfRow ? Number(pfRow.credit || 0) : 0;
      const esiA = esiRow ? Number(esiRow.credit || 0) : 0;
      const advA = advRow ? Number(advRow.credit || 0) : 0;
      const othA = othRow ? Number(othRow.credit || 0) : 0;
      if (dedVal <= 0 && (pfA + esiA + advA + othA) > 0) {
        dedVal = Number((pfA + esiA + advA + othA).toFixed(2));
        const parts: string[] = [];
        if (pfA > 0) parts.push(`PF ${symbol}${pfA.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
        if (esiA > 0) parts.push(`ESI ${symbol}${esiA.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
        if (advA > 0) parts.push(`Adv ${symbol}${advA.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
        if (othA > 0) parts.push(`Other ${symbol}${othA.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
        dedDtls = parts.join(' • ');
      }
      const key = `${String(grp.voucher_no || '').trim().toLowerCase()}|${String(grp.party || '').trim().toLowerCase()}`;
      if (!payStat || payStat === 'POSTED') {
        payStat = paidSalaryKeys.has(key) ? 'PAID' : 'UNPAID';
      }
    } else if (vTypeLower === 'salary payout') {
      payStat = 'PAID';
      if (grossVal <= 0) grossVal = rowGrossDrCr;
    }

    // Fallback for invoices/notes when only Debtors/Creditors line exists
    if ((netVal <= 0 || taxVal <= 0) && (vTypeLower.includes('sales') || vTypeLower.includes('purchase') || vTypeLower.includes('note'))) {
      if (rowGrossDrCr > 0 && taxVal <= 0) {
        netVal = Number((rowGrossDrCr / 1.18).toFixed(2));
        taxVal = Number((rowGrossDrCr - netVal).toFixed(2));
        if (!taxLbl) taxLbl = 'GST';
      }
    }

    if (grossVal <= 0) {
      grossVal = netVal > 0 ? Number((netVal + dedVal).toFixed(2)) : rowGrossDrCr;
    }
    if (netVal <= 0) {
      netVal = rowGrossDrCr;
    }
    if (!payStat) {
      payStat =
        vTypeLower.includes('bank cash withdrawal') || vTypeLower.includes('cash deposit to bank')
          ? 'CONTRA'
          : vTypeLower.includes('payment')
          || vTypeLower.includes('counter')
          || vTypeLower.includes('cash')
          || vTypeLower.includes('request settlement')
          || vTypeLower.includes('asset purchase')
            ? 'PAID'
            : 'POSTED';
    }

    // Populate synthetic sub-lines for 1-line Sales/Purchase rows so click-to-expand still works cleanly.
    if (grp.rows.length === 1 && netVal > 0 && taxVal > 0 && (vTypeLower.includes('sales') || vTypeLower.includes('purchase') || vTypeLower.includes('note'))) {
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

    grp.grossAmt = Number(grossVal.toFixed(2));
    grp.netAmt = Number(netVal.toFixed(2));
    grp.taxAmt = Number(taxVal.toFixed(2));
    grp.taxLabel = taxLbl;
    grp.deductionAmt = Number(dedVal.toFixed(2));
    grp.deductionDetails = dedDtls;
    grp.paymentStatus = payStat;

    runBal = Number((runBal + grp.primaryDr - grp.primaryCr).toFixed(2));
    grp.closingBal = runBal;

    // Avoid double-counting Salary Payout in Gross/Tax/Cut totals since Salary Sheet already carries the gross & deductions.
    if (vTypeLower !== 'salary payout') {
      totalGross += grp.grossAmt;
      totalTax += grp.taxAmt;
      totalDed += grp.deductionAmt;
    }
    totalDr += grp.primaryDr;
    totalCr += grp.primaryCr;

    const ym = String(grp.posting_date || '').slice(0, 7) || 'Unknown';
    const cur = monthMap.get(ym) || { month: ym, plus: 0, minus: 0, count: 0 };
    cur.plus += grp.primaryDr;
    cur.minus += grp.primaryCr;
    cur.count += 1;
    monthMap.set(ym, cur);
  }

  return {
    groups: [...chronoGroups].reverse(),
    totals: {
      gross: Number(totalGross.toFixed(2)),
      tax: Number(totalTax.toFixed(2)),
      deduction: Number(totalDed.toFixed(2)),
      debit: Number(totalDr.toFixed(2)),
      credit: Number(totalCr.toFixed(2)),
      closing: Number(runBal.toFixed(2)),
    },
    monthlySummary: Array.from(monthMap.values()).sort((a, b) => b.month.localeCompare(a.month)),
  };
}
