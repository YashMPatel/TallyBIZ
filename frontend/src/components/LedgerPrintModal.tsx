import React, { useEffect, useMemo } from 'react';
import { X, Printer } from 'lucide-react';
import type { GLEntryRow, PurchaseInvoice, SalesInvoice } from '../types/erp';
import {
  buildStatementVoucherGroups,
  type StatementBuildResult,
  type StatementVoucherGroup,
} from '../utils/glHelpers';

interface LedgerPrintModalProps {
  entries: GLEntryRow[];
  accountFilter: string;
  partyFilter: string;
  totalDebit: number;
  totalCredit: number;
  closingBalance: number;
  company?: any;
  invoices?: SalesInvoice[];
  purchases?: PurchaseInvoice[];
  statementGroups?: StatementVoucherGroup[];
  statementTotals?: StatementBuildResult['totals'];
  periodLabel?: string;
  onClose: () => void;
}

export const LedgerPrintModal: React.FC<LedgerPrintModalProps> = ({
  entries,
  accountFilter,
  partyFilter,
  totalDebit,
  totalCredit,
  closingBalance,
  company,
  invoices = [],
  purchases = [],
  statementGroups,
  statementTotals,
  periodLabel = 'All Time',
  onClose,
}) => {
  const partyLabel = partyFilter !== 'all' ? partyFilter : (accountFilter !== 'all' ? accountFilter : 'General_Ledger');
  const targetFileName = `Statement_${partyLabel.replace(/[^a-zA-Z0-9]/g, '_')}`;

  useEffect(() => {
    const originalTitle = document.title;
    document.title = targetFileName;
    return () => {
      document.title = originalTitle;
    };
  }, [targetFileName]);

  const handlePrint = () => {
    window.print();
  };

  const sym = company?.symbol || company?.currency_symbol || (company?.currency === 'CAD' || company?.currency === 'USD' ? '$' : '₹');

  const computed = useMemo(() => {
    if (statementGroups && statementTotals) {
      return {
        groups: [...statementGroups].sort(
          (a, b) => String(a.posting_date || '').localeCompare(String(b.posting_date || '')),
        ),
        totals: statementTotals,
      };
    }
    const built = buildStatementVoucherGroups(entries, invoices, purchases, sym, accountFilter);
    return {
      groups: [...built.groups].sort(
        (a, b) => String(a.posting_date || '').localeCompare(String(b.posting_date || '')),
      ),
      totals: entries.length > 0
        ? built.totals
        : {
            gross: 0,
            tax: 0,
            deduction: 0,
            debit: totalDebit,
            credit: totalCredit,
            closing: closingBalance,
          },
    };
  }, [statementGroups, statementTotals, entries, invoices, purchases, sym, accountFilter, totalDebit, totalCredit, closingBalance]);

  const fmt = (n: number) => Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dispDebit = computed.totals.debit;
  const dispCredit = computed.totals.credit;
  const dispClosing = computed.totals.closing;
  const dispGross = computed.totals.gross;
  const dispTax = computed.totals.tax;
  const dispDed = computed.totals.deduction;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.65)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 200,
        overflowY: 'auto',
        padding: '20px',
      }}
    >
      <style>{`
        @page {
          size: A4 landscape;
          margin: 8mm;
        }
        @media print {
          html, body {
            width: 100% !important;
            height: 100% !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #fff !important;
          }
          body * {
            visibility: hidden;
          }
          #printable-ledger-statement, #printable-ledger-statement * {
            visibility: visible;
          }
          #printable-ledger-statement {
            position: absolute !important;
            left: 0 !important;
            top: 0 !important;
            width: 100% !important;
            margin: 0 !important;
            padding: 8mm !important;
            box-shadow: none !important;
            border: none !important;
            box-sizing: border-box !important;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>

      <div
        style={{
          background: '#fff',
          borderRadius: '12px',
          width: '1120px',
          maxWidth: '98vw',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
          display: 'flex',
          flexDirection: 'column',
          maxHeight: '94vh',
        }}
      >
        {/* Controls Header */}
        <div
          className="no-print"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '14px 22px',
            borderBottom: '1px solid #e2e8f0',
          }}
        >
          <span style={{ fontWeight: '700', color: '#0f172a', fontSize: '15px' }}>
            Detailed Ledger Statement Preview — {partyLabel} ({periodLabel})
          </span>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
            <button
              onClick={handlePrint}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                background: '#0284c7',
                color: '#fff',
                border: 'none',
                padding: '8px 16px',
                borderRadius: '6px',
                cursor: 'pointer',
                fontWeight: '600',
              }}
            >
              <Printer size={16} /> Print / Save PDF
            </button>
            <button
              onClick={onClose}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                background: '#ef4444',
                color: '#fff',
                border: 'none',
                padding: '8px 14px',
                borderRadius: '6px',
                cursor: 'pointer',
                fontWeight: '600',
              }}
            >
              <X size={16} /> Close
            </button>
          </div>
        </div>

        {/* Printable Statement Sheet */}
        <div
          id="printable-ledger-statement"
          style={{
            padding: '24px 28px',
            overflowY: 'auto',
            fontFamily: 'system-ui, -apple-system, sans-serif',
            color: '#0f172a',
            boxSizing: 'border-box',
            width: '100%',
          }}
        >
          {/* Header */}
          <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '2px solid #0284c7', paddingBottom: '14px' }}>
            <div style={{ maxWidth: '60%' }}>
              <h1 style={{ margin: '0 0 4px 0', fontSize: '21px', fontWeight: 'bold', color: '#0284c7' }}>
                {company?.name || 'TallyBIZ Pvt Ltd'}
              </h1>
              <p style={{ margin: 0, fontSize: '11.5px', color: '#475569', lineHeight: '1.4' }}>
                {company?.address || ''}<br />
                {company?.gstin ? (
                  <>GSTIN / Tax ID: <strong>{company.gstin}</strong></>
                ) : null}
                {company?.state ? <> | State: {company.state}</> : null}
              </p>
            </div>
            <div style={{ textAlign: 'right' }}>
              <span style={{ display: 'inline-block', background: '#e0f2fe', color: '#0369a1', padding: '4px 10px', borderRadius: '4px', fontWeight: 'bold', fontSize: '12px', letterSpacing: '0.05em', marginBottom: '6px' }}>
                DETAILED ACCOUNT LEDGER STATEMENT
              </span>
              <p style={{ margin: 0, fontSize: '11.5px', color: '#334155', lineHeight: '1.45' }}>
                <strong>Period:</strong> {periodLabel}<br />
                <strong>Generated On:</strong> {new Date().toISOString().split('T')[0]}<br />
                <strong>Ledger:</strong> {accountFilter === 'all' ? 'Personal / Consolidated Ledger' : accountFilter}
              </p>
            </div>
          </div>

          {/* Party & Totals Summary Strip */}
          <div style={{ margin: '14px 0', padding: '10px 14px', background: '#f8fafc', borderRadius: '6px', border: '1px solid #e2e8f0', display: 'grid', gridTemplateColumns: '1.5fr repeat(5, 1fr)', gap: '10px', alignItems: 'center' }}>
            <div>
              <span style={{ fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.04em', color: '#64748b', fontWeight: 'bold' }}>
                Account / Party
              </span>
              <div style={{ fontSize: '15px', fontWeight: '800', color: '#0f172a', marginTop: '2px' }}>
                {partyFilter !== 'all' ? partyFilter : (accountFilter !== 'all' ? accountFilter : 'All Transacting Parties')}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <span style={{ fontSize: '10px', textTransform: 'uppercase', color: '#64748b', fontWeight: 'bold' }}>Gross / Base</span>
              <div style={{ fontSize: '13px', fontWeight: '700', color: '#0f172a' }}>{sym} {fmt(dispGross)}</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <span style={{ fontSize: '10px', textTransform: 'uppercase', color: '#0369a1', fontWeight: 'bold' }}>Total Tax</span>
              <div style={{ fontSize: '13px', fontWeight: '700', color: '#0369a1' }}>{sym} {fmt(dispTax)}</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <span style={{ fontSize: '10px', textTransform: 'uppercase', color: '#b45309', fontWeight: 'bold' }}>Other Cuts</span>
              <div style={{ fontSize: '13px', fontWeight: '700', color: '#b45309' }}>{sym} {fmt(dispDed)}</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <span style={{ fontSize: '10px', textTransform: 'uppercase', color: '#15803d', fontWeight: 'bold' }}>Dr / Cr</span>
              <div style={{ fontSize: '11.5px', fontWeight: '700', color: '#15803d' }}>+{sym}{fmt(dispDebit)}</div>
              <div style={{ fontSize: '11.5px', fontWeight: '700', color: '#dc2626' }}>-{sym}{fmt(dispCredit)}</div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <span style={{ fontSize: '10px', textTransform: 'uppercase', color: '#64748b', fontWeight: 'bold' }}>
                Closing Balance
              </span>
              <div style={{ fontSize: '14px', fontWeight: '800', color: dispClosing >= 0 ? '#15803d' : '#b91c1c' }}>
                {sym} {fmt(dispClosing)} {dispClosing >= 0 ? 'Dr' : 'Cr'}
              </div>
            </div>
          </div>

          {/* Detailed Transactions Ledger Table */}
          <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '18px', fontSize: '11px', tableLayout: 'auto' }}>
            <thead>
              <tr style={{ background: '#f1f5f9', borderBottom: '2px solid #cbd5e1', color: '#334155' }}>
                <th style={{ padding: '7px 6px', textAlign: 'left', whiteSpace: 'nowrap' }}>Date</th>
                <th style={{ padding: '7px 6px', textAlign: 'left', whiteSpace: 'nowrap' }}>Voucher</th>
                <th style={{ padding: '7px 6px', textAlign: 'center', whiteSpace: 'nowrap' }}>Status</th>
                <th style={{ padding: '7px 6px', textAlign: 'left' }}>Particulars</th>
                <th style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>Gross/Base ({sym})</th>
                <th style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>Tax ({sym})</th>
                <th style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>Other Cut ({sym})</th>
                <th style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>Debit (+)</th>
                <th style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>Credit (-)</th>
                <th style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>Balance</th>
              </tr>
            </thead>
            <tbody>
              {computed.groups.length > 0 ? (
                computed.groups.map((grp, idx) => (
                  <tr key={grp.vKey || idx} style={{ borderBottom: '1px solid #e2e8f0' }}>
                    <td style={{ padding: '7px 6px', whiteSpace: 'nowrap' }}>{grp.posting_date}</td>
                    <td style={{ padding: '7px 6px', whiteSpace: 'nowrap' }}>
                      <strong>{grp.voucher_type}</strong> #{String(grp.voucher_no || '').replace(/^#/, '')}
                    </td>
                    <td style={{ padding: '7px 6px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                      <span style={{
                        padding: '2px 6px',
                        borderRadius: '4px',
                        fontSize: '9.5px',
                        fontWeight: '800',
                        background: grp.paymentStatus === 'PAID' ? '#dcfce7' : grp.paymentStatus === 'UNPAID' ? '#fee2e2' : grp.paymentStatus === 'PARTIAL' ? '#fef3c7' : '#f1f5f9',
                        color: grp.paymentStatus === 'PAID' ? '#15803d' : grp.paymentStatus === 'UNPAID' ? '#b91c1c' : grp.paymentStatus === 'PARTIAL' ? '#b45309' : '#475569',
                      }}>
                        {grp.paymentStatus || 'POSTED'}
                      </span>
                    </td>
                    <td style={{ padding: '7px 6px' }}>
                      <div style={{ fontWeight: '600', color: '#0f172a' }}>{grp.summaryText}</div>
                      {grp.party && grp.party !== '-' && (
                        <div style={{ fontSize: '10px', color: '#64748b' }}>
                          Party: {grp.party}{grp.unitLabel ? ` • Unit: ${grp.unitLabel}` : ''}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: '600' }}>
                      {grp.grossAmt > 0 ? fmt(grp.grossAmt) : '-'}
                    </td>
                    <td style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap', color: '#0369a1', fontWeight: '600' }}>
                      {grp.taxAmt > 0 ? (
                        <>
                          <div>{fmt(grp.taxAmt)}</div>
                          {grp.taxLabel && <div style={{ fontSize: '9.5px', color: '#64748b' }}>{grp.taxLabel}</div>}
                        </>
                      ) : '-'}
                    </td>
                    <td style={{ padding: '7px 6px', textAlign: 'right', color: '#b45309', fontWeight: '600' }}>
                      {grp.deductionAmt > 0 ? (
                        <>
                          <div style={{ whiteSpace: 'nowrap' }}>{fmt(grp.deductionAmt)}</div>
                          {grp.deductionDetails && <div style={{ fontSize: '9.5px', color: '#64748b' }}>{grp.deductionDetails}</div>}
                        </>
                      ) : '-'}
                    </td>
                    <td style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap', color: '#15803d', fontWeight: grp.primaryDr > 0 ? '700' : 'normal' }}>
                      {grp.primaryDr > 0 ? fmt(grp.primaryDr) : '-'}
                    </td>
                    <td style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap', color: '#dc2626', fontWeight: grp.primaryCr > 0 ? '700' : 'normal' }}>
                      {grp.primaryCr > 0 ? fmt(grp.primaryCr) : '-'}
                    </td>
                    <td style={{ padding: '7px 6px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: '700', color: grp.closingBal >= 0 ? '#15803d' : '#b91c1c' }}>
                      {fmt(grp.closingBal)} {grp.closingBal >= 0 ? 'Dr' : 'Cr'}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={10} style={{ padding: '14px', textAlign: 'center', color: '#64748b' }}>
                    No ledger transactions found for this period.
                  </td>
                </tr>
              )}
            </tbody>
            <tfoot>
              <tr style={{ background: '#f8fafc', borderTop: '2px solid #94a3b8', fontWeight: '800', fontSize: '11.5px' }}>
                <td colSpan={4} style={{ padding: '9px 6px', textAlign: 'right' }}>GRAND TOTAL ({computed.groups.length} Vouchers):</td>
                <td style={{ padding: '9px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>{sym} {fmt(dispGross)}</td>
                <td style={{ padding: '9px 6px', textAlign: 'right', whiteSpace: 'nowrap', color: '#0369a1' }}>{sym} {fmt(dispTax)}</td>
                <td style={{ padding: '9px 6px', textAlign: 'right', whiteSpace: 'nowrap', color: '#b45309' }}>{sym} {fmt(dispDed)}</td>
                <td style={{ padding: '9px 6px', textAlign: 'right', whiteSpace: 'nowrap', color: '#15803d' }}>+{sym} {fmt(dispDebit)}</td>
                <td style={{ padding: '9px 6px', textAlign: 'right', whiteSpace: 'nowrap', color: '#dc2626' }}>-{sym} {fmt(dispCredit)}</td>
                <td style={{ padding: '9px 6px', textAlign: 'right', whiteSpace: 'nowrap', color: dispClosing >= 0 ? '#15803d' : '#b91c1c' }}>
                  {sym} {fmt(dispClosing)} {dispClosing >= 0 ? 'Dr' : 'Cr'}
                </td>
              </tr>
            </tfoot>
          </table>

          {/* Footer Signature Box */}
          <div style={{ marginTop: '32px', paddingTop: '14px', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', fontSize: '11px', color: '#64748b' }}>
            <div>
              <p style={{ margin: '0 0 2px 0', fontWeight: 'bold', color: '#334155' }}>Confirmation Note:</p>
              Please verify all entries, tax, and deduction breakdowns against your records. Report any discrepancies within 7 days.
            </div>
            <div style={{ textAlign: 'center' }}>
              <p style={{ margin: '0 0 28px 0', fontWeight: 'bold', color: '#334155' }}>For, {company?.name || 'Authorised Signatory'}</p>
              <span style={{ borderTop: '1px dashed #94a3b8', paddingTop: '4px', display: 'inline-block', width: '160px' }}>
                Authorised Signatory
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};