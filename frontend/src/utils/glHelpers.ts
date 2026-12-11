import type { GLEntryRow } from '../types/erp';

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
  return accountName.trim().toLowerCase() === filterName.trim().toLowerCase();
}

export function buildSalaryRequestLedgerRows(requests: unknown[]): GLEntryRow[] {
  const rows: GLEntryRow[] = [];
  requests.forEach((value, requestIndex) => {
    if (!value || typeof value !== 'object') return;
    const request = value as Record<string, unknown>;
    if (String(request.request_type || '').toUpperCase() !== 'SALARY') return;
    if (String(request.status || '').toUpperCase() === 'REJECTED') return;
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

      const net = Number(line.amount ?? line.net_amount ?? line.net_salary ?? 0);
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
        remarks: `${String(request.title || 'Worker Salary Sheet')} • Net ₹${netText} • ${payoutDetails}`,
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
