export interface Customer {
  id?: number;
  customer_name: string;
  customer_type: 'Company' | 'Individual';
  gst_category: 'Unregistered' | 'Registered Regular' | 'Registered Composition';
  gstin?: string;
  email?: string;
  mobile_no?: string;
  city?: string;
  postal_code?: string;
  address?: string;
}

export interface Supplier {
  id?: number;
  supplier_name: string;
  supplier_type: 'Company' | 'Individual';
  gst_category: 'Unregistered' | 'Registered Regular' | 'Registered Composition';
  gstin?: string;
  email?: string;
  mobile_no?: string;
  city?: string;
  postal_code?: string;
  address?: string;
}

export interface Item {
  hsn_code?: string;
  gst_rate?: number | string;
  id?: number;
  item_code: string;
  item_name: string;
  category: string;
  unit: string;
  alt_unit?: string;
  conversion_factor?: number | string;
  standard_rate: number | string;
  selling_rate?: number | string;
  current_stock: number | string;
}

export interface GLEntryRow {
  id: number;
  posting_date: string;
  account: string;
  party_type: string | null;
  party: string | null;
  voucher_type: string;
  voucher_no: string;
  against: string;
  remarks: string;
  debit: number;
  credit: number;
  balance: number;
  unit_id?: number;
  unit_name?: string;
  division_name?: string;
  net_amount?: number;
  tax_amount?: number;
  tax_label?: string;
  gross_amount?: number;
  deduction_amount?: number;
  deduction_details?: string;
  payment_status?: string;
}

export interface VoucherNavigationRequest {
  eventId: number;
  voucherNo: string;
  voucherType: string;
  row: GLEntryRow;
}

export interface SalesInvoiceItem {
  item: number;
  quantity: number;
  rate: number;
  amount: number;
}

export interface SalesInvoice {
  due_date?: string;
  tax_rate?: string | number;
  id?: number;
  invoice_number: string;
  customer?: number;
  customer_name: string;
  posting_date: string;
  net_total: number | string;
  tax_amount: number | string;
  grand_total: number | string;
  status: string;
  rejection_reason?: string;
  items: SalesInvoiceItem[];
  discount_percentage?: number;
  discount_amount?: number;
  is_foc?: boolean;
  amount: number; // Net Taxable Amount
}

export interface PurchaseInvoiceItem {
  item: number;
  quantity: number;
  rate: number;
  amount: number;
}

export interface PurchaseInvoice {
  id?: number;
  bill_number: string;
  supplier?: number;
  supplier_name: string;
  posting_date: string;
  net_total: number | string;
  tax_amount: number | string;
  grand_total: number | string;
  status: string;
  rejection_reason?: string;
  items: PurchaseInvoiceItem[];
  discount_percentage?: number;
  discount_amount?: number;
  is_foc?: boolean;
  amount: number;
}

export interface PaymentEntry {
  id?: number;
  voucher_no: string;
  payment_type: 'Receive' | 'Pay';
  posting_date: string;
  party_type: string;
  party_name: string;
  mode_of_payment: 'Bank' | 'Cash' | 'Cheque';
  paid_amount: number | string;
  reference_no?: string;
  remarks?: string;
}

export interface FinancialStatements {
  income: { sales: number; total_income: number };
  expense: { purchases: number; total_expense: number };
  profit: { gross_profit: number; net_profit: number };
  gst: { input_itc: number; output_liability: number; net_payable: number };
  balance_sheet: {
    assets: { bank_cash: number; debtors_receivable: number; total_assets: number };
    liabilities: { creditors_payable: number; gst_payable: number; total_liabilities: number };
  };
}

export interface StockLedgerRow {
  id: number;
  posting_date: string;
  item_code: string;
  item_name: string;
  voucher_type: string;
  voucher_no: string;
  in_qty: number;
  out_qty: number;
  balance_qty: number;
  valuation_rate: number;
  balance_value: number;
}

export interface JournalEntryLineForm {
  account: string;
  party_type?: string;
  party_name?: string;
  debit: string;
  credit: string;
}

export interface JournalEntryPayload {
  voucher_no: string;
  posting_date: string;
  voucher_type: 'Journal Entry' | 'Contra Entry' | 'Expense Entry';
  narration: string;
  lines: JournalEntryLineForm[];
}