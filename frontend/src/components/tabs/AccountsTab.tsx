import { useState, type FC } from 'react';
import { Download, Plus, Printer } from 'lucide-react';
import { DataTable } from '../DataTable';
import type { GLEntryRow } from '../../types/erp';
import { exportToCSV } from '../../utils/erpHelpers';

interface AccountsTabProps {
  glEntries: GLEntryRow[];
  allPartyNames: string[];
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
}

export const AccountsTab: FC<AccountsTabProps> = ({
  glEntries,
  allPartyNames,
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
}) => {
  const symbol = localStorage.getItem('active_company_symbol') || '₹';
  const [glSearchText, setGlSearchText] = useState('');
  const [periodPreset, setPeriodPreset] = useState<'ALL' | 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_YEAR'>('ALL');

  const dynamicAccounts = Array.from(new Set([
    'Sales Income',
    'Cost of Goods Sold',
    'Debtors',
    'Creditors',
    'Bank Account',
    'Cash Account',
    'Output GST',
    'Input GST',
    'Freight & Adjustments',
    ...glEntries.map((g) => g.account).filter(Boolean),
  ]));

  const filteredRawEntries = glEntries.filter((g) => {
    const q = glSearchText.trim().toLowerCase();
    if (!q) return true;
    return `${g.posting_date} ${g.voucher_type} ${g.voucher_no} ${g.account} ${g.party || ''}`.toLowerCase().includes(q);
  });

  const chronoEntries = [...filteredRawEntries].sort(
    (a, b) => String(a.posting_date || '').localeCompare(String(b.posting_date || '')) || (Number(a.id || 0) - Number(b.id || 0))
  );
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
  const displayedGlEntries = [...chronoWithBal].reverse();
  const effectiveDebit = glEntries.length > 0 ? calcDebit : totalDebit;
  const effectiveCredit = glEntries.length > 0 ? calcCredit : totalCredit;
  const effectiveClosing = glEntries.length > 0 ? calcRunning : closingBalance;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
        <div>
          <h1 style={{ fontSize: '24px', fontWeight: 'bold', margin: '0 0 6px 0' }}>General Ledger Entries</h1>
          <p style={{ margin: 0, color: '#64748b', fontSize: '14px' }}>Unified double-entry bookkeeping ledger & individual party statements</p>
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button
            onClick={() => {
              const exportData = glEntries.map((r) => ({
                Date: r.posting_date,
                Voucher: `${r.voucher_type} #${r.voucher_no}`,
                Account: r.account,
                Party: r.party || '-',
                [`Debit (${symbol})`]: r.debit,
                [`Credit (${symbol})`]: r.credit,
                [`Balance (${symbol})`]: r.balance,
              }));
              exportToCSV(exportData, 'General_Ledger');
            }}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#10b981', color: '#fff', border: 'none', padding: '10px 16px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600' }}
          >
            <Download size={16} /> Export CSV
          </button>
          <button
            onClick={() => setShowLedgerPrintModal(true)}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#0284c7', color: '#fff', border: 'none', padding: '10px 16px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600' }}
          >
            <Printer size={16} /> Print Statement
          </button>
          <button
            onClick={onNewJournalEntry}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#0f766e', color: '#fff', border: 'none', padding: '10px 16px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600' }}
          >
            <Plus size={16} /> New Journal Entry
          </button>
        </div>
      </div>

      {/* Filter Row */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', background: '#fff', padding: '16px 20px', borderRadius: '10px', border: '1px solid #e2e8f0', marginBottom: '20px' }}>
        <div>
          <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Filter by Account</label>
          <select
            value={glAccountFilter}
            onChange={(e) => setGlAccountFilter(e.target.value)}
            style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}
          >
            <option value="all">All Accounts &amp; Partners (Complete Ledger)</option>
            {dynamicAccounts.map((acc) => (
              <option key={acc} value={acc}>{acc}</option>
            ))}
          </select>
        </div>
        <div>
          <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Filter by Party</label>
          <select
            value={glPartyFilter}
            onChange={(e) => setGlPartyFilter(e.target.value)}
            style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}
          >
            <option value="all">All Parties</option>
            {allPartyNames.map((p) => (
              <option key={p} value={p}>{p}</option>
            ))}
          </select>
        </div>
        <div>
          <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Search Voucher / Party / Partner</label>
          <input
            type="text"
            placeholder="Search name, INV, PMT, JV..."
            value={glSearchText}
            onChange={(e) => setGlSearchText(e.target.value)}
            style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
          />
        </div>
        <div>
          <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Month / Year Quick Filter</label>
          <select
            value={periodPreset}
            onChange={(e) => {
              const val = e.target.value as 'ALL' | 'THIS_MONTH' | 'LAST_MONTH' | 'THIS_YEAR';
              setPeriodPreset(val);
              const now = new Date();
              const y = now.getFullYear();
              const m = String(now.getMonth() + 1).padStart(2, '0');
              if (val === 'ALL') {
                setFromDate('');
                setToDate('');
              } else if (val === 'THIS_MONTH') {
                setFromDate(`${y}-${m}-01`);
                setToDate(`${y}-${m}-${new Date(y, now.getMonth() + 1, 0).getDate()}`);
              } else if (val === 'LAST_MONTH') {
                const prev = new Date(y, now.getMonth() - 1, 1);
                const py = prev.getFullYear();
                const pm = String(prev.getMonth() + 1).padStart(2, '0');
                setFromDate(`${py}-${pm}-01`);
                setToDate(`${py}-${pm}-${new Date(py, prev.getMonth() + 1, 0).getDate()}`);
              } else if (val === 'THIS_YEAR') {
                setFromDate(`${y}-01-01`);
                setToDate(`${y}-12-31`);
              }
            }}
            style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}
          >
            <option value="ALL">All Time</option>
            <option value="THIS_MONTH">This Month</option>
            <option value="LAST_MONTH">Last Month</option>
            <option value="THIS_YEAR">Full Year ({new Date().getFullYear()})</option>
          </select>
        </div>
        <div>
          <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>From Date</label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}
          />
        </div>
        <div>
          <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>To Date</label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}
          />
        </div>
      </div>

      {/* Summary Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '20px', marginBottom: '20px' }}>
        <div style={{ background: '#fff', padding: '16px 20px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
          <span style={{ fontSize: '12px', color: '#64748b', fontWeight: '600' }}>Total Debits</span>
          <h3 style={{ margin: '6px 0 0 0', fontSize: '20px', color: '#0f172a' }}>
            {symbol} {effectiveDebit.toFixed(2)}
          </h3>
        </div>
        <div style={{ background: '#fff', padding: '16px 20px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
          <span style={{ fontSize: '12px', color: '#64748b', fontWeight: '600' }}>Total Credits</span>
          <h3 style={{ margin: '6px 0 0 0', fontSize: '20px', color: '#0f172a' }}>
            {symbol} {effectiveCredit.toFixed(2)}
          </h3>
        </div>
        <div style={{ background: '#fff', padding: '16px 20px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
          <span style={{ fontSize: '12px', color: '#64748b', fontWeight: '600' }}>Statement Closing Balance</span>
          <h3 style={{ margin: '6px 0 0 0', fontSize: '20px', color: '#0284c7' }}>
            {symbol} {Math.abs(effectiveClosing).toFixed(2)} {effectiveClosing >= 0 ? 'Dr' : 'Cr'}
          </h3>
        </div>
      </div>

      <DataTable<GLEntryRow>
        columns={[
          { header: 'Date', accessor: 'posting_date' },
          { header: 'Voucher', accessor: (r) => `${r.voucher_type} #${r.voucher_no}` },
          { header: 'Account', accessor: 'account' },
          { header: 'Party', accessor: (r) => r.party || '-' },
          {
            header: `Debit (${symbol})`,
            accessor: (r) => {
              const val = Number(r.debit || 0);
              if (val <= 0) return '-';
              if (r.account === 'Freight & Adjustments') {
                return <span style={{ color: '#dc2626', fontWeight: 600 }}>-{symbol} {val.toFixed(2)}</span>;
              }
              return `${symbol} ${val.toFixed(2)}`;
            },
          },
          {
            header: `Credit (${symbol})`,
            accessor: (r) => {
              const val = Number(r.credit || 0);
              if (val <= 0) return '-';
              if (r.account === 'Freight & Adjustments') {
                return <span style={{ color: '#16a34a', fontWeight: 600 }}>+{symbol} {val.toFixed(2)}</span>;
              }
              return `${symbol} ${val.toFixed(2)}`;
            },
          },
          {
            header: `Running Bal (${symbol})`,
            accessor: (r) => {
              const bal = Number(r.balance || 0);
              const isLessAdj = r.account === 'Freight & Adjustments' && Number(r.debit || 0) > 0 && Math.abs(bal) === Number(r.debit || 0);
              if (bal < 0 || isLessAdj) {
                return <strong style={{ color: '#dc2626' }}>-{symbol} {Math.abs(bal).toFixed(2)}</strong>;
              }
              return <strong>{symbol} {bal.toFixed(2)}</strong>;
            },
          },
        ]}
        data={displayedGlEntries}
        emptyMessage="No ledger entries match the selected filters."
      />
    </div>
  );
};