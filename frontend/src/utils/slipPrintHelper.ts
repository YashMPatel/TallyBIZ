/**
 * slipPrintHelper.ts
 * Indian currency (Lakhs/Crores) converter & A4 3-slips-per-page print helper.
 */

export interface SlipData {
  slipNumber: string; date: string; partyName: string; amount: number;
  description?: string; paymentMode?: string; remarks?: string;
  companyName?: string; companySubtitle?: string; authorizedBy?: string;
}

export interface PrintSlipsOptions { documentTitle?: string; defaultCompanyName?: string; }

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

const twoDigits = (n: number): string => n === 0 ? "" : n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? " " + ONES[n % 10] : ""}`;

const threeDigits = (n: number): string => {
  if (n === 0) return "";
  const h = Math.floor(n / 100), rem = n % 100;
  return [h ? `${ONES[h]} Hundred` : "", rem ? twoDigits(rem) : ""].filter(Boolean).join(" ");
};

function integerToIndianWords(n: number): string {
  if (n === 0) return "Zero";
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const rem = n % 1000;
  return [
    crore ? `${integerToIndianWords(crore)} Crore` : "",
    lakh ? `${twoDigits(lakh)} Lakh` : "",
    thousand ? `${twoDigits(thousand)} Thousand` : "",
    rem ? threeDigits(rem) : "",
  ].filter(Boolean).join(" ");
}

export function numberToIndianRupeesWords(amount: number): string {
  if (!Number.isFinite(amount)) throw new Error("Invalid amount provided for conversion.");
  const totalPaise = Math.round(Math.abs(amount) * 100);
  const rupees = Math.floor(totalPaise / 100), paise = totalPaise % 100;
  const rupeePart = `${integerToIndianWords(rupees)} ${rupees === 1 ? "Rupee" : "Rupees"}`;
  const paisePart = paise > 0 ? ` and ${twoDigits(paise)} Paise` : "";
  return `${amount < 0 ? "Minus " : ""}${rupeePart}${paisePart} Only`;
}

export const formatIndianCurrency = (amount: number): string =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);

const escapeHtml = (val: string): string =>
  val.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function renderSingleSlipHtml(slip: SlipData, defaultCompany: string): string {
  const company = escapeHtml(slip.companyName || defaultCompany);
  const sub = slip.companySubtitle ? `<div class="company-sub">${escapeHtml(slip.companySubtitle)}</div>` : "";
  const descText = slip.description ? escapeHtml(slip.description) : "-";
  const modeText = slip.paymentMode ? escapeHtml(slip.paymentMode) : "-";

  return `
    <article class="slip">
      <header class="slip-header">
        <div class="header-left" style="display:flex;align-items:center;gap:2.8mm;">
          <div class="company-logo" aria-hidden="true">
            <img src="${window.location.origin}/favicon.svg" alt="Logo" style="width:42px;height:42px;object-fit:contain;display:block;" />
          </div>
          <div>
            <h2 class="company-name">${company}</h2>
            ${sub}
          </div>
        </div>
        <div class="meta-block">
          <div><strong>Slip No:</strong> ${escapeHtml(slip.slipNumber)}</div>
          <div><strong>Date:</strong> ${escapeHtml(slip.date)}</div>
        </div>
      </header>

      <div class="slip-body">
        <div class="row fixed-1line">
          <span class="label">Paid To / Received From:</span>
          <span class="value strong clamp-1">${escapeHtml(slip.partyName)}</span>
        </div>
        <div class="row fixed-1line">
          <span class="label">Particulars:</span>
          <span class="value clamp-1">${descText}</span>
        </div>
        <div class="row amount-row">
          <div class="amount-box">
            <span class="label">Amount:</span>
            <span class="amount-figure">${formatIndianCurrency(slip.amount)}</span>
          </div>
          <div class="mode-box">
            <span class="label">Mode:</span>
            <span class="value strong">${modeText}</span>
          </div>
        </div>
        <div class="words-row">
          <span class="label">Amount in Words:</span>
          <span class="words-text">${escapeHtml(numberToIndianRupeesWords(slip.amount))}</span>
        </div>
      </div>

      <footer class="slip-footer">
        <div class="signature"><div class="sig-line"></div><span>Receiver Signature</span></div>
        <div class="signature"><div class="sig-line"></div><span>${escapeHtml(slip.authorizedBy || "Authorized Signatory")}</span></div>
      </footer>
    </article>`;
}

export function printSlipsA4ThreePerPage(slips: SlipData[], options: PrintSlipsOptions = {}): void {
  if (!slips?.length) { console.warn("printSlipsA4ThreePerPage: No slips provided."); return; }

  const title = escapeHtml(options.documentTitle || "Payment Slips");
  const defaultCompany = options.defaultCompanyName || "Receipt / Payment Voucher";
  const pagesHtml = Array.from({ length: Math.ceil(slips.length / 3) }, (_, i) => {
    const group = slips.slice(i * 3, i * 3 + 3).map((s) => renderSingleSlipHtml(s, defaultCompany)).join("");
    return `<section class="a4-page">${group}</section>`;
  }).join("");

  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /><title>${title}</title>
  <style>
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #111827; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .a4-page {
      width: 210mm;
      height: 297mm;
      padding: 6mm 10mm;
      display: flex;
      flex-direction: column;
      justify-content: flex-start;
      gap: 6mm;
      page-break-after: always;
      break-after: page;
    }
    .a4-page:last-child { page-break-after: auto; break-after: auto; }
    .slip {
      width: 190mm;
      height: 91mm;
      min-height: 91mm;
      max-height: 91mm;
      border: 1.5px solid #1f2937;
      border-radius: 6px;
      padding: 4mm 6mm;
      display: grid;
      grid-template-rows: 13mm 48mm 20mm;
      position: relative;
      overflow: hidden;
    }
    .slip:not(:last-child)::after {
      content: "✂ - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -";
      position: absolute;
      bottom: -4.4mm;
      left: 0;
      right: 0;
      text-align: center;
      font-size: 9.5pt;
      color: #6b7280;
      letter-spacing: 1px;
      line-height: 1;
      white-space: nowrap;
    }
    .slip-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 1.5px solid #374151;
      padding-bottom: 2mm;
      height: 13mm;
      overflow: hidden;
    }
    .company-logo { flex-shrink: 0; display: flex; align-items: center; justify-content: center; }
    .company-name { font-size: 15pt; font-weight: 700; line-height: 1.15; color: #000; }
    .company-sub { font-size: 10.5pt; color: #374151; margin-top: 0.5mm; }
    .meta-block { text-align: right; font-size: 11.5pt; line-height: 1.3; white-space: nowrap; }
    .slip-body {
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 2.2mm;
      height: 48mm;
      overflow: hidden;
      padding-top: 1.5mm;
    }
    .row { display: flex; align-items: baseline; gap: 2mm; font-size: 12pt; line-height: 1.25; }
    .fixed-1line { height: 6mm; overflow: hidden; }
    .clamp-1 { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 132mm; display: inline-block; }
    .label { font-weight: 600; color: #374151; white-space: nowrap; }
    .value { color: #111827; }
    .strong { font-weight: 700; font-size: 12.5pt; }
    .amount-row { justify-content: space-between; align-items: center; height: 10mm; }
    .amount-box { display: inline-flex; align-items: center; gap: 2.5mm; border: 1.5px solid #111827; background: #f3f4f6; padding: 1.2mm 3.5mm; border-radius: 4px; }
    .amount-figure { font-size: 15pt; font-weight: 800; color: #000; }
    .mode-box { font-size: 12pt; }
    .words-row {
      height: 12mm;
      font-size: 11pt;
      line-height: 1.3;
      background: #f9fafb;
      padding: 1.2mm 2.5mm;
      border-radius: 3px;
      overflow: hidden;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
    }
    .words-text { font-weight: 600; font-style: italic; color: #111827; }
    .slip-footer {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      height: 20mm;
      padding-top: 11mm;
      font-size: 11pt;
    }
    .signature { text-align: center; min-width: 48mm; font-weight: 600; }
    .sig-line { border-top: 1px solid #111827; margin-bottom: 1mm; }
    @media screen { body { background: #e5e7eb; padding: 10mm 0; } .a4-page { background: #fff; margin: 0 auto 10mm; box-shadow: 0 4px 12px rgba(0,0,0,.15); } }
  </style></head><body>${pagesHtml}<script>window.onload = () => { window.focus(); window.print(); };</script></body></html>`;

  const printWindow = window.open("", "_blank", "width=900,height=1100");
  if (!printWindow) throw new Error("Unable to open print window. Please allow pop-ups for this site.");
  printWindow.document.open();
  printWindow.document.write(html);
  printWindow.document.close();
}
