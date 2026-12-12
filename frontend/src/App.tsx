import { COMMON_HSN_LIST, suggestHsnFromNameOrCategory } from './utils/hsnLookup';
import { useState, useEffect, useRef, useCallback, type FormEvent } from 'react';
import { InvoicePrintModal } from './components/InvoicePrintModal';
import { PurchaseBillPrintModal } from './components/PurchaseBillPrintModal';
import { PaymentPrintModal } from './components/PaymentPrintModal';
import { LedgerPrintModal } from './components/LedgerPrintModal';
import { FinancialReportPrintModal } from './components/FinancialReportPrintModal';
import { GSTPrintModal } from './components/GSTPrintModal';
import { LineItemsEditor } from './components/LineItemsEditor';
import { SellingTab } from './components/tabs/SellingTab';
import { BuyingTab } from './components/tabs/BuyingTab';
import { StockTab } from './components/tabs/StockTab';
import { PaymentsTab } from './components/tabs/PaymentsTab';
import { CustomersTab } from './components/tabs/CustomersTab';
import { SuppliersTab } from './components/tabs/SuppliersTab';
import { StockLedgerTab } from './components/tabs/StockLedgerTab';
import { ProductionTab } from './components/tabs/ProductionTab';
import { AccountsTab, type LedgerPrintPayload } from './components/tabs/AccountsTab';
import { GSTTab } from './components/tabs/GSTTab';
import { ReportsTab } from './components/tabs/ReportsTab';
import { JournalEntryModal } from './components/JournalEntryModal';
import { PaymentReconciliationModal } from './components/PaymentReconciliationModal';
import type { Customer, Supplier, Item, GLEntryRow, SalesInvoice, PurchaseInvoice, PaymentEntry, StockLedgerRow, FinancialStatements, JournalEntryPayload, VoucherNavigationRequest } from './types/erp';
import { X, RefreshCw, Bell, CheckCircle } from 'lucide-react';
import { API_BASE, GST_SLABS, getErrorMessage, newLine, getNextItemCode } from './utils/erpHelpers';
import { loadMasterCache, saveMasterCache } from './db/tallybizDb';
import { enqueueOfflineVoucher, isNetworkFailure } from './db/offlineSyncEngine';
import { OfflineSyncBanner } from './components/OfflineSyncBanner';
import { fieldStyle, getSalesPaymentStatusMap, getPurchasePaymentStatusMap, type DashboardSummary, type LineForm } from './utils/erpHelpers';
import ReturnsTab from './components/tabs/ReturnsTab';
import { AuthProvider, useAuth } from './context/AuthContext';
import { Login } from './components/Login';
import { ApprovalsTab } from './components/tabs/ApprovalsTab';
import { UserProfileModal } from './company_users/UserProfileModal';
import { UserManagementTab } from './company_users/UserManagementTab';
import { useTallyNavigation } from './hooks/useTallyNavigation';
import { QuitConfirmModal } from './components/QuitConfirmModal';
import { CompanyGateway } from './components/CompanyGateway';
import { ModuleHub } from './components/ModuleHub';
import { AppVersionBanner } from './components/AppVersionBanner';
import { UnitOperationsTab } from './components/tabs/UnitOperationsTab';
import { CapitalLoansTab } from './components/tabs/CapitalLoansTab';
import { BankAccountsTab } from './components/tabs/BankAccountsTab';

function MainERPApp() {
  const { isAuthenticated, user, logout } = useAuth();

  const [activeTab, setActiveTab] = useState<'menu' | 'selling' | 'buying' | 'customers' | 'suppliers' | 'payments' | 'stock' | 'stock-ledger' | 'production' | 'accounts' | 'ReturnsTab' | 'reports' | 'gst' | 'approvals'| 'users_management' | 'petty_cash' | 'bank_accounts' | 'capital_loans'>('menu');
  const [voucherNavigation, setVoucherNavigation] = useState<VoucherNavigationRequest | null>(null);
  const voucherNavigationSequence = useRef(0);
  const [searchQuery, setSearchQuery] = useState('');

  const [activeCompany, setActiveCompany] = useState<any>(() => {
    const saved = localStorage.getItem('active_company');
    if (saved) {
      try { return JSON.parse(saved); } catch (e) {}
    }
    return null;
  });

  // --- Company Gateway & Division/Unit States ---
  const [companies, setCompanies] = useState<any[]>([]);
  const [businessUnits, setBusinessUnits] = useState<any[]>([]);
  const [unitsLoaded, setUnitsLoaded] = useState<boolean>(false);
  const [bankAccountsList, setBankAccountsList] = useState<any[]>([]);
  const [showAddUnitModal, setShowAddUnitModal] = useState(false);
  const [newUnitName, setNewUnitName] = useState('');
  const [newUnitType, setNewUnitType] = useState('MANUFACTURING');
  const [activeUnitId, setActiveUnitId] = useState<string>(() => localStorage.getItem('active_unit_id') || 'all');
  const [liveNotifications, setLiveNotifications] = useState<any[]>([]);
  const [completedNotifications, setCompletedNotifications] = useState<any[]>([]);
  const [showNotifDropdown, setShowNotifDropdown] = useState(false);
  const [notifBankId, setNotifBankId] = useState<string>('');
  const [notifCustomAmounts, setNotifCustomAmounts] = useState<Record<number, string>>({});


  const fetchLiveNotifications = useCallback(async () => {
    if (!isAuthenticated || !activeCompany?.id) return;
    try {
      const tok = localStorage.getItem('access_token');
      const rStr = String((user as any)?.role || '');
      const hdrs: Record<string, string> = { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(rStr ? { 'X-User-Role': rStr } : {}) };
      const res = await fetch(`${API_BASE}/accounts/requests/?company_id=${activeCompany.id}&scope=notifications`, { headers: hdrs });
      if (res.ok) {
        const rows = await res.json();
        const rUp = rStr.toUpperCase().replace(/\s+/g, '_');
        const isAcc = rUp === 'ACCOUNTS' || rUp === 'ACCOUNTANT' || rUp === 'ACCOUNTS_&_TREASURY';
        const nonSalary = (Array.isArray(rows) ? rows : []).filter(
          (r: any) => String(r.request_type || '').toUpperCase() !== 'SALARY'
        );
        const openOnly = nonSalary.filter((r: any) =>
          isAcc
            ? (r.status === 'APPROVED' || r.status === 'OPEN')
            : (r.status === 'OPEN' || r.status === 'APPROVED' || r.status === 'RECONFIRM_NEEDED')
        );
        const completedOnly = nonSalary.filter((r: any) => r.status === 'COMPLETED_PAID').slice(0, 10);
        setLiveNotifications(openOnly);
        setCompletedNotifications(completedOnly);
      }
    } catch {}
  }, [isAuthenticated, activeCompany?.id, user]);

  useEffect(() => {
    void fetchLiveNotifications();
    const timer = setInterval(() => {
      void fetchLiveNotifications();
    }, 25000);
    return () => clearInterval(timer);
  }, [fetchLiveNotifications, activeUnitId]);

  const [reviewingNotif, setReviewingNotif] = useState<any | null>(null);
  const [reviewNotifRows, setReviewNotifRows] = useState<any[]>([]);
  const [reviewNotifTitle, setReviewNotifTitle] = useState('');
  const [reviewNotifDetails, setReviewNotifDetails] = useState('');
  const [reviewSaving, setReviewSaving] = useState(false);

  const openNotifReviewModal = (n: any) => {
    setShowNotifDropdown(false);
    setReviewingNotif(n);
    setReviewNotifTitle(n.title || '');
    setReviewNotifDetails(n.details || '');
    const items = Array.isArray(n.line_items)
      ? n.line_items.map((li: any) => ({
          ...li,
          payout_mode: ['BANK', 'UPI', 'CASH'].includes(String(li.payout_mode || '').toUpperCase())
            ? String(li.payout_mode).toUpperCase()
            : 'BANK',
          account_details: String(li.account_details || ''),
        }))
      : [];
    setReviewNotifRows(items);
  };

  const handleSaveNotifReview = async (andPayMode?: 'BANK' | 'CASH') => {
    if (!activeCompany?.id || !reviewingNotif) return;
    setReviewSaving(true);
    try {
      const updatedItems = reviewNotifRows.map((r) => {
        const gross = Number(r.gross_amount || r.amount || 0);
        const pf = Number(r.pf || 0);
        const pt = Number(r.pt || 0);
        const esi = Number(r.esi || 0);
        const other = Number(r.other_deductions || 0);
        const net = reviewingNotif.request_type === 'SALARY'
          ? Math.max(0, gross - pf - pt - esi - other)
          : Number(r.amount || 0);
        const mLabel = r.payout_mode === 'CASH' ? 'Cash' : r.payout_mode === 'UPI' ? 'UPI' : 'Bank Transfer';
        const acct = String(r.account_details || '').trim();
        return {
          ...r,
          pf,
          pt,
          esi,
          other_deductions: other,
          account_details: acct,
          payout_label: acct ? `${mLabel} (${acct})` : mLabel,
          amount: net,
        };
      });
      const newTotal = updatedItems.length > 0
        ? updatedItems.reduce((s, r) => s + Number(r.amount || 0), 0)
        : Number(reviewingNotif.amount || 0);

      const putRes = await fetch(`${API_BASE}/accounts/requests/${reviewingNotif.id}/?company_id=${activeCompany.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: reviewNotifTitle.trim() || reviewingNotif.title,
          details: reviewNotifDetails,
          line_items: updatedItems,
          amount: newTotal,
        }),
      });
      if (putRes.ok) {
        if (andPayMode) {
          await handleQuickNotifPay(reviewingNotif.id, andPayMode);
        } else {
          await fetchLiveNotifications();
        }
        setReviewingNotif(null);
      }
    } catch {}
    setReviewSaving(false);
  };

  const handleQuickNotifApprove = async (reqId: number) => {
    if (!activeCompany?.id) return;
    try {
      const tok = localStorage.getItem('access_token');
      const rStr = String((user as any)?.role || '');
      const actorName = (user as any)?.first_name
        ? `${(user as any).first_name} ${(user as any).last_name || ''}`.trim()
        : ((user as any)?.username || 'Approver');
      const res = await fetch(`${API_BASE}/accounts/requests/${reqId}/resolve/?company_id=${activeCompany.id}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
          ...(rStr ? { 'X-User-Role': rStr } : {}),
        },
        body: JSON.stringify({
          action: 'APPROVE',
          resolved_by: actorName,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || 'Failed to approve request.');
        return;
      }
      await fetchLiveNotifications();
      setTimeout(() => { void loadData(activeCompany.id); }, 0);
    } catch {}
  };

  const handleDismissCompletedNotif = async (reqId: number) => {
    if (!activeCompany?.id) return;
    try {
      const tok = localStorage.getItem('access_token');
      const rStr = String((user as any)?.role || '');
      const res = await fetch(`${API_BASE}/accounts/requests/${reqId}/resolve/?company_id=${activeCompany.id}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
          ...(rStr ? { 'X-User-Role': rStr } : {}),
        },
        body: JSON.stringify({ action: 'ACCEPT_CLEAR' }),
      });
      if (res.ok) {
        await fetchLiveNotifications();
      }
    } catch {}
  };

  const handleQuickNotifPay = async (reqId: number, mode: 'BANK' | 'CASH' | 'FUND_UNIT_BANK') => {
    if (!activeCompany?.id) return;
    try {
      const tok = localStorage.getItem('access_token');
      const rStr = String((user as any)?.role || '');
      const actorName = (user as any)?.first_name
        ? `${(user as any).first_name} ${(user as any).last_name || ''}`.trim()
        : ((user as any)?.username || 'Accounts Dept');
      const hoBanks = bankAccountsList.filter(
        (bk: any) => !bk.unit_id || String(bk.unit_name || '').toLowerCase().includes('head office')
      );
      const chosenBank = notifBankId || String(hoBanks[0]?.id || bankAccountsList[0]?.id || '');
      const notifObj = liveNotifications.find((item: any) => item.id === reqId);
      const targetUnitBank = notifObj
        ? bankAccountsList.find((bk: any) => String(bk.unit_id || '') === String(notifObj.from_unit_id || ''))
        : undefined;
      const res = await fetch(`${API_BASE}/accounts/requests/${reqId}/resolve/?company_id=${activeCompany.id}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
          ...(rStr ? { 'X-User-Role': rStr } : {}),
        },
        body: JSON.stringify({
          action: 'PAY_AND_POST',
          payment_mode: mode,
          bank_account_id: chosenBank || undefined,
          target_unit_bank_id: targetUnitBank?.id || undefined,
          transfer_amount: notifCustomAmounts[reqId] ? Number(notifCustomAmounts[reqId]) : undefined,
          resolved_by: actorName,
          resolution_note: mode === 'FUND_UNIT_BANK'
            ? `Transferred to Unit Bank by ${actorName}`
            : `Paid via ${mode === 'CASH' ? 'Cash' : 'Bank Transfer'} by ${actorName}`,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || 'Transfer / payment failed.');
        return;
      }
      await fetchLiveNotifications();
      setTimeout(() => { void loadData(activeCompany.id); }, 0);
    } catch {}
  };

  // Sync logged-in user to localStorage for RBAC API headers
  useEffect(() => {
    if (user) {
      localStorage.setItem('rbac_user', JSON.stringify(user));
    } else {
      localStorage.removeItem('rbac_user');
    }
  }, [user]);


  useEffect(() => {
    if (!isAuthenticated || !activeCompany?.id) {
      return;
    }
    fetch(`${API_BASE}/accounts/bank-accounts/?company_id=${activeCompany.id}&unit_id=${activeUnitId}`).then((r) => (r.ok ? r.json() : [])).then((b) => setBankAccountsList(Array.isArray(b) ? b : [])).catch(() => {});
    setUnitsLoaded(false);
    fetch(`${API_BASE}/accounts/units/?company_id=${activeCompany.id}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((rows) => {
        const list = Array.isArray(rows) ? rows : (rows?.units || rows?.results || []);
        setBusinessUnits(list);
        const uAny: any = user || {};
        const rUpper = String(uAny.role || '').trim().toUpperCase();
        const isAdminOrHO = Boolean(
          uAny.is_superuser ||
          uAny.is_staff ||
          rUpper === 'ADMIN' ||
          rUpper === 'SUPERADMIN' ||
          rUpper === 'HO' ||
          rUpper.includes('HEAD OFFICE') ||
          rUpper.includes('HEADOFFICE')
        );
        let savedUnitId = localStorage.getItem('active_unit_id') || 'all';
        const isOnlyAdmin = Boolean(uAny.is_superuser || uAny.is_staff || rUpper === 'ADMIN' || rUpper === 'SUPERADMIN');
        if (isOnlyAdmin && !localStorage.getItem('active_unit_id')) {
          savedUnitId = 'all';
          localStorage.setItem('active_unit_id', 'all');
          setActiveUnitId('all');
        }
        const isHOSubUser = !isOnlyAdmin && isAdminOrHO;
        if (isHOSubUser && list.length > 0) {
          const hoUnit = list.find((u: any) => u.unit_type === 'HO') || list[0];
          if (hoUnit && (savedUnitId === 'all' || !list.some((u: any) => String(u.id) === String(savedUnitId)))) {
            savedUnitId = String(hoUnit.id);
            localStorage.setItem('active_unit_id', savedUnitId);
            setActiveUnitId(savedUnitId);
          }
        }
        if (!isAdminOrHO && list.length > 0) {
          const forcedId = uAny.assigned_unit_id ? String(uAny.assigned_unit_id) : '';
          const wantType = (rUpper.includes('PRODUCTION') || rUpper.includes('FACTORY') || rUpper.includes('MFG'))
            ? 'MANUFACTURING'
            : 'TRADING';
          const matchedUnit = (forcedId && list.find((u: any) => String(u.id) === forcedId))
            || list.find((u: any) => u.unit_type === wantType)
            || list.find((u: any) => u.unit_type !== 'HO')
            || list[0];
          if (matchedUnit && String(matchedUnit.id) !== String(savedUnitId)) {
            savedUnitId = String(matchedUnit.id);
            localStorage.setItem('active_unit_id', savedUnitId);
            setActiveUnitId(savedUnitId);
          }
        }
        const curUnit = list.find((u: any) => String(u.id) === String(savedUnitId));
        if (curUnit?.unit_type === 'MANUFACTURING') {
          setActiveTab((prev) => (prev === 'selling' ? 'production' : prev));
        } else if (curUnit?.unit_type === 'HO') {
          setActiveTab((prev) => (prev === 'selling' ? 'payments' : prev));
        } else if (curUnit?.unit_type === 'TRADING') {
          setActiveTab((prev) => (prev === 'production' || prev === 'payments' ? 'selling' : prev));
        }
        setUnitsLoaded(true);
      })
      .catch(() => {
        setBusinessUnits([]);
        setUnitsLoaded(true);
      });
  }, [isAuthenticated, activeCompany?.id]);

  const handleCleanLogout = useCallback(() => {
    setActiveCompany(null);
    setCompanies([]);
    setShowUserDropdown(false);
    localStorage.removeItem('active_company');
    localStorage.removeItem('active_company_id');
    localStorage.removeItem('active_company_symbol');
    localStorage.removeItem('active_unit_id');
    localStorage.removeItem('rbac_user');
    setActiveTab('selling');
    logout();
  }, [logout]);

  // 1. Fetch accessible companies on login (filtered by logged-in user)
  useEffect(() => {
    if (!isAuthenticated || !user) return;
    const fetchCompanies = async () => {
      try {
        const params = new URLSearchParams();
        if (user?.id) params.append('user_id', String(user.id));
        if (user?.username) params.append('username', user.username);

        const token = localStorage.getItem('access_token');
        const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
        const res = await fetch(`${API_BASE}/accounts/companies/?${params.toString()}`, { headers });
        if (res.ok) {
          const data = await res.json();
          const compList = Array.isArray(data) ? data : (data.results || []);
          setCompanies(compList);

          if (compList.length >= 1) {
            // Refresh activeCompany with latest address/gstin/bank_details from API
            setActiveCompany((prev: any) => {
              if (!prev) return null;
              const matched = compList.find((c: any) => c.id === prev.id);
              if (matched) {
                localStorage.setItem('active_company', JSON.stringify(matched));
                return matched;
              }
              localStorage.removeItem('active_company');
              return null;
            });
          }
        }
      } catch (err) {
        void err;
      }
    };

    fetchCompanies();
  }, [isAuthenticated, user]);

  const currencySymbol = activeCompany?.symbol || activeCompany?.currency_symbol || (localStorage.getItem('active_company_symbol') || '₹');

  // Data states
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [invoices, setInvoices] = useState<SalesInvoice[]>([]);
  const [purchases, setPurchases] = useState<PurchaseInvoice[]>([]);
  const [payments, setPayments] = useState<PaymentEntry[]>([]);
  const [glEntries, setGlEntries] = useState<GLEntryRow[]>([]);
  const [stockLedger, setStockLedger] = useState<StockLedgerRow[]>([]);
  const [finance, setFinance] = useState<FinancialStatements | null>(null);
  const [dashboardSummary, setDashboardSummary] = useState<DashboardSummary>({
    total_sales: 0,
    total_purchases: 0,
    bank_balance: 0,
    currency_symbol: currencySymbol
  });
  const [partyOutstanding, setPartyOutstanding] = useState<{
    customers: Record<string, number>;
    suppliers: Record<string, number>;
    total_receivable: number;
    total_payable: number;
  }>({
    customers: {},
    suppliers: {},
    total_receivable: 0,
    total_payable: 0,
  });
  const [showFinancePrintModal, setShowFinancePrintModal] = useState<boolean>(false);
  const [gstData, setGstData] = useState<any[]>([]);
  const [showGstModal, setShowGstModal] = useState<boolean>(false);
  const [showJournalModal, setShowJournalModal] = useState<boolean>(false);
  const [showReconciliationModal, setShowReconciliationModal] = useState<boolean>(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [profileGate, setProfileGate] = useState<{ checked: boolean; verified: boolean; pending: boolean }>({
    checked: false,
    verified: false,
    pending: false,
  });

  const checkProfileVerificationStatus = useCallback(async () => {
    const uObj: any = user || {};
    const roleU = String(uObj.role || '').trim().toUpperCase();
    const isAdm = Boolean(uObj.is_superuser || uObj.is_staff || roleU === 'ADMIN' || roleU === 'SUPERADMIN');
    if (!user) {
      setProfileGate({ checked: false, verified: false, pending: false });
      return;
    }
    if (isAdm) {
      setProfileGate({ checked: true, verified: true, pending: false });
      return;
    }
    try {
      const headers: Record<string, string> = {};
      let tok =
        uObj.access ||
        uObj.token ||
        localStorage.getItem('access_token') ||
        localStorage.getItem('tallybiz_access') ||
        localStorage.getItem('access') ||
        localStorage.getItem('token') ||
        '';
      const rbacRaw = localStorage.getItem('rbac_user');
      if (rbacRaw) {
        const parsed = JSON.parse(rbacRaw);
        if (!tok) tok = parsed?.access || parsed?.token || '';
        if (parsed?.id) headers['X-User-ID'] = String(parsed.id);
        if (parsed?.username) headers['X-Username'] = String(parsed.username);
      } else {
        if (uObj.id) headers['X-User-ID'] = String(uObj.id);
        if (uObj.username) headers['X-Username'] = String(uObj.username);
      }
      if (tok) headers['Authorization'] = `Bearer ${tok}`;
      const res = await fetch(`${API_BASE}/org/profile/`, { headers, credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        const isVerified = data.profile_verified === true;
        setProfileGate({
          checked: true,
          verified: isVerified,
          pending: Boolean(data.has_pending_profile),
        });
        if (isVerified) {
          try {
            const rbacRaw = localStorage.getItem('rbac_user');
            if (rbacRaw) {
              const parsed = JSON.parse(rbacRaw);
              parsed.profile_verified = true;
              localStorage.setItem('rbac_user', JSON.stringify(parsed));
            }
          } catch {}
        }
      } else {
        setProfileGate({ checked: true, verified: false, pending: false });
      }
    } catch {
      setProfileGate({ checked: true, verified: false, pending: false });
    }
  }, [user]);

  useEffect(() => {
    checkProfileVerificationStatus();
  }, [checkProfileVerificationStatus]);
  const [showUserDropdown, setShowUserDropdown] = useState(false);

  // Request status
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestSeq = useRef(0);

  // Filters & Date Range
  const [glAccountFilter, setGlAccountFilter] = useState<string>('all');
  const [glPartyFilter, setGlPartyFilter] = useState<string>('all');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [stockItemFilter, setStockItemFilter] = useState<string>('all');

  // Print Modals
  const [selectedInvoiceForPrint, setSelectedInvoiceForPrint] = useState<SalesInvoice | null>(null);
  const [selectedPurchaseForPrint, setSelectedPurchaseForPrint] = useState<PurchaseInvoice | null>(null);
  const [selectedPaymentForPrint, setSelectedPaymentForPrint] = useState<PaymentEntry | null>(null);
  const [showLedgerPrintModal, setShowLedgerPrintModal] = useState<boolean>(false);
  const [ledgerPrintPayload, setLedgerPrintPayload] = useState<LedgerPrintPayload | null>(null);

  const [editingId, setEditingId] = useState<number | null>(null);

  // Form Modals
  const [showCustomerModal, setShowCustomerModal] = useState(false);
  const [showSupplierModal, setShowSupplierModal] = useState(false);
  const [showItemModal, setShowItemModal] = useState(false);
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [showPurchaseModal, setShowPurchaseModal] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);

  // Forms
  const [customerForm, setCustomerForm] = useState<Customer>({
    customer_name: '',
    customer_type: 'Company',
    gst_category: 'Unregistered',
    gstin: '',
    email: '',
    mobile_no: '',
    city: '',
    postal_code: '',
    address: ''
  });

  const [supplierForm, setSupplierForm] = useState<Supplier>({
    supplier_name: '',
    supplier_type: 'Company',
    gst_category: 'Registered Regular',
    gstin: '',
    email: '',
    mobile_no: '',
    city: '',
    postal_code: '',
    address: ''
  });

  const [itemForm, setItemForm] = useState({
    item_code: '',
    item_name: '',
    category: 'General',
    unit: 'Nos',
    alt_unit: '',
    conversion_factor: '1',
    hsn_code: '',
    gst_rate: '18',
    standard_rate: '0',
    selling_rate: '0',
    current_stock: '0'
  });

  const [invoiceForm, setInvoiceForm] = useState(() => ({
    invoice_number: 'INV-0001', 
    customer_id: '', 
    posting_date: new Date().toISOString().split('T')[0],
    due_date: new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0],
    tax_rate: '18', 
    status: 'Draft', 
    lines: [newLine()]
  }));

  const [modalAllInvoices, setModalAllInvoices] = useState<any[]>([]);
  const [modalAllPurchases, setModalAllPurchases] = useState<any[]>([]);
  const [modalAllPayments, setModalAllPayments] = useState<any[]>([]);

  useEffect(() => {
    if (!showPaymentModal) return;
    const compId = localStorage.getItem('active_company_id') || localStorage.getItem('company_id') || '';
    let token = '';
    for (const store of [localStorage, sessionStorage]) {
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i) || '';
        const v = store.getItem(k) || '';
        if ((k.includes('token') || k.includes('jwt') || k.includes('access')) && v.length > 20 && !v.startsWith('{')) {
          token = v.replace(/^"|"$/g, '');
          break;
        }
      }
      if (token) break;
    }
    const hdrs: Record<string, string> = { 'X-Unit-Id': 'all' };
    if (compId) hdrs['X-Company-Id'] = compId;
    if (token) hdrs['Authorization'] = `Bearer ${token}`;
    const qComp = compId ? `company_id=${compId}&` : '';

    fetch(`${API_BASE}/selling/invoices/?${qComp}unit_id=all`, { headers: hdrs })
      .then(r => r.ok ? r.json() : [])
      .then(d => setModalAllInvoices(Array.isArray(d) ? d : (d.results || [])))
      .catch(() => {});

    fetch(`${API_BASE}/buying/invoices/?${qComp}unit_id=all`, { headers: hdrs })
      .then(r => r.ok ? r.json() : [])
      .then(d => setModalAllPurchases(Array.isArray(d) ? d : (d.results || [])))
      .catch(() => {});

    fetch(`${API_BASE}/accounts/payments/?${qComp}unit_id=all`, { headers: hdrs })
      .then(r => r.ok ? r.json() : [])
      .then(d => setModalAllPayments(Array.isArray(d) ? d : (d.results || [])))
      .catch(() => {});
  }, [showPaymentModal, payments.length]);

  const [paymentForm, setPaymentForm] = useState({
    voucher_no: 'PAY-0001',
    payment_type: 'Receive' as 'Receive' | 'Pay',
    posting_date: new Date().toISOString().split('T')[0],
    party_type: 'Customer',
    party_name: '',
    mode_of_payment: 'Bank' as 'Bank' | 'Cash' | 'Cheque',
    paid_amount: '0',
    reference_no: '',
    remarks: ''
  });

  const [purchaseForm, setPurchaseForm] = useState(() => ({
    bill_number: 'PUR-0001', 
    supplier_id: '', 
    posting_date: new Date().toISOString().split('T')[0],
    due_date: new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0],
    tax_rate: '18', 
    status: 'Submitted', 
    lines: [newLine()]
  }));

  // --- Tally Style Navigation Setup ---
  const isAnyModalOpen = Boolean(
    showCustomerModal || showSupplierModal || showItemModal ||
    showInvoiceModal || showPurchaseModal || showPaymentModal ||
    showFinancePrintModal || showGstModal || showJournalModal ||
    showReconciliationModal || isProfileOpen || selectedInvoiceForPrint ||
    selectedPurchaseForPrint || selectedPaymentForPrint || showLedgerPrintModal
  );

  const closeAllModals = () => {
    setShowCustomerModal(false);
    setShowSupplierModal(false);
    setShowItemModal(false);
    setShowInvoiceModal(false);
    setShowPurchaseModal(false);
    setShowPaymentModal(false);
    setShowFinancePrintModal(false);
    setShowGstModal(false);
    setShowJournalModal(false);
    setShowReconciliationModal(false);
    setIsProfileOpen(false);
    setSelectedInvoiceForPrint(null);
    setSelectedPurchaseForPrint(null);
    setSelectedPaymentForPrint(null);
    setShowLedgerPrintModal(false);
    setEditingId(null);
  };

  const onNavigateToVoucher = (voucherNo: string, voucherType: string, row: GLEntryRow) => {
    const number = String(voucherNo || '').replace(/^#/, '').trim();
    const type = String(voucherType || row.voucher_type || '').toLowerCase();
    let destination: typeof activeTab = 'accounts';
    if (/^REQ-/i.test(number)) {
      destination = 'petty_cash';
    } else if (type.includes('credit note') || type.includes('sales return') || /^CN-/i.test(number)) {
      destination = 'ReturnsTab';
    } else if (type.includes('debit note') || type.includes('purchase return') || /^DN-/i.test(number)) {
      destination = 'ReturnsTab';
    } else if (/^INV-/i.test(number) || type.includes('sales invoice')) {
      destination = 'selling';
    } else if (/^PUR-/i.test(number) || type.includes('purchase')) {
      destination = 'buying';
    } else if (/^(PAY|REC)-/i.test(number) || type.includes('payment') || type.includes('receipt')) {
      destination = 'payments';
    }

    closeAllModals();
    setActiveTab(destination);
    setVoucherNavigation({
      eventId: ++voucherNavigationSequence.current,
      voucherNo: number,
      voucherType,
      row,
    });
  };

  const onVoucherNavigationHandled = useCallback((eventId: number) => {
    setVoucherNavigation((current) => current?.eventId === eventId ? null : current);
  }, []);

  const { showQuitModal, setShowQuitModal, handleStepBack } = useTallyNavigation({
    isModalOpen: isAnyModalOpen,
    closeActiveModal: closeAllModals,
    activeView: activeTab,
    setActiveView: (view: any) => setActiveTab(view),
    activeCompany,
    setActiveCompany: (val: any) => {
      if (!val) {
        const curId = localStorage.getItem('active_company_id');
        if (curId) localStorage.setItem('last_active_company_id', curId);
        localStorage.removeItem('active_company');
        localStorage.removeItem('active_company_id');
      }
      setActiveCompany(val);
    },
    onLogout: handleCleanLogout,
    defaultView: 'menu',
  });

  const loadData = useCallback(async (targetCompId?: string | number) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setLoadError(null);
    const compId = targetCompId || activeCompany?.id || localStorage.getItem('active_company_id') || '';
    const numericCompId = Number(compId) || 0;
    let hasLocalCache = false;
    let cachedSyncTime = '';

    if (numericCompId) {
      const cached = await loadMasterCache(numericCompId);
      if (cached && seq === requestSeq.current) {
        hasLocalCache = true;
        if (cached.lastSyncedAt) {
          cachedSyncTime = new Date(cached.lastSyncedAt).toLocaleString();
        }
        if (cached.customers) setCustomers([...cached.customers].sort((a: any, b: any) => (b.id || 0) - (a.id || 0)));
        if (cached.suppliers) setSuppliers([...cached.suppliers].sort((a: any, b: any) => (b.id || 0) - (a.id || 0)));
        if (cached.items) setItems([...cached.items].sort((a: any, b: any) => (b.id || 0) - (a.id || 0)));
        if (cached.salesInvoices) setInvoices([...cached.salesInvoices].sort((a: any, b: any) => (b.id || 0) - (a.id || 0)));
        if (cached.purchaseInvoices) setPurchases([...cached.purchaseInvoices].sort((a: any, b: any) => (b.id || 0) - (a.id || 0)));
        if (cached.payments) setPayments([...cached.payments].sort((a: any, b: any) => (b.id || 0) - (a.id || 0)));
        if (cached.glEntries) setGlEntries([...cached.glEntries].sort((a: any, b: any) => (b.id || 0) - (a.id || 0)));
        if (cached.stockLedger) setStockLedger([...cached.stockLedger].sort((a: any, b: any) => (b.id || 0) - (a.id || 0)));
        if (cached.finance) setFinance(cached.finance);
        if (cached.gstData) setGstData(cached.gstData);
        if (cached.dashboardSummary) setDashboardSummary(cached.dashboardSummary);
        if (cached.partyOutstanding) setPartyOutstanding(cached.partyOutstanding);
        setLoading(false);
      }
    }

    try {
      const compParam = compId ? `company_id=${compId}` : '';

      const glParams = new URLSearchParams();
      if (glAccountFilter !== 'all') glParams.append('account', glAccountFilter);
      if (glPartyFilter !== 'all') glParams.append('party', glPartyFilter);
      if (fromDate) glParams.append('from_date', fromDate);
      if (toDate) glParams.append('to_date', toDate);
      if (compId) glParams.append('company_id', compId.toString());

      const stockParams = new URLSearchParams();
      if (stockItemFilter !== 'all') stockParams.append('item_id', stockItemFilter);
      if (compId) stockParams.append('company_id', compId.toString());

      const [resCust, resSupp, resItems, resInvoices, resPurch, resPay, resGL, resStock, resFin, resGST, resDash, resParty] = await Promise.all([
        fetch(`${API_BASE}/selling/customers/?${compParam}`),
        fetch(`${API_BASE}/buying/suppliers/?${compParam}`),
        fetch(`${API_BASE}/stock/items/?${compParam}`),
        fetch(`${API_BASE}/selling/invoices/?${compParam}`),
        fetch(`${API_BASE}/buying/invoices/?${compParam}`),
        fetch(`${API_BASE}/accounts/payments/?${compParam}`),
        fetch(`${API_BASE}/accounts/general-ledger/?${glParams.toString()}`),
        fetch(`${API_BASE}/stock/stock-ledger/?${stockParams.toString()}`),
        fetch(`${API_BASE}/accounts/financial-statements/?${compParam}`, { headers: { ...(localStorage.getItem('access_token') ? { Authorization: `Bearer ${localStorage.getItem('access_token')}` } : {}), 'X-User-Role': String((user as any)?.role || '') } }),
        fetch(`${API_BASE}/accounts/gst-returns/?${compParam}`),
        fetch(`${API_BASE}/accounts/dashboard-summary/?${compParam}`, { headers: { ...(localStorage.getItem('access_token') ? { Authorization: `Bearer ${localStorage.getItem('access_token')}` } : {}), 'X-User-Role': String((user as any)?.role || '') } }),
        fetch(`${API_BASE}/accounts/party-outstanding/?${compParam}`)
      ]);

      if (seq !== requestSeq.current) return;

      const failed: string[] = [];
      const read = async <T,>(label: string, res: Response): Promise<T | null> => {
        if (!res.ok) { failed.push(label); return null; }
        try { return (await res.json()) as T; }
        catch { failed.push(label); return null; }
      };

      const [cust, supp, itemList, inv, pur, pay, gl, stock, fin, gst, dash, party] = await Promise.all([
        read<Customer[]>('Customers', resCust),
        read<Supplier[]>('Suppliers', resSupp),
        read<Item[]>('Items', resItems),
        read<SalesInvoice[]>('Sales invoices', resInvoices),
        read<PurchaseInvoice[]>('Purchase bills', resPurch),
        read<PaymentEntry[]>('Payments', resPay),
        read<GLEntryRow[]>('General ledger', resGL),
        read<StockLedgerRow[]>('Stock ledger', resStock),
        read<FinancialStatements>('Financial statements', resFin),
        read<any[]>('GST returns', resGST),
        read<DashboardSummary>('Dashboard summary', resDash),
        read<any>('Party Outstanding', resParty)
      ]);

      if (cust) setCustomers([...cust].sort((a: any, b: any) => b.id - a.id));
      if (supp) setSuppliers([...supp].sort((a: any, b: any) => b.id - a.id));
      if (itemList) setItems([...itemList].sort((a: any, b: any) => b.id - a.id));
      if (inv) setInvoices([...inv].sort((a: any, b: any) => b.id - a.id));
      if (pur) setPurchases([...pur].sort((a: any, b: any) => b.id - a.id));
      if (pay) setPayments([...pay].sort((a: any, b: any) => b.id - a.id));
      if (gl) setGlEntries([...gl].sort((a: any, b: any) => b.id - a.id));
      if (stock) setStockLedger([...stock].sort((a: any, b: any) => b.id - a.id));
      if (fin) setFinance(fin);
      if (gst) setGstData(gst);
      if (dash) setDashboardSummary(dash);
      if (party) setPartyOutstanding(party);

      if (numericCompId) {
        void saveMasterCache(numericCompId, {
          customers: cust,
          suppliers: supp,
          items: itemList,
          salesInvoices: inv,
          purchaseInvoices: pur,
          payments: pay,
          glEntries: gl,
          stockLedger: stock,
          finance: fin,
          gstData: gst,
          dashboardSummary: dash,
          partyOutstanding: party,
        });
      }

      if (failed.length > 0) {
        setLoadError(
          hasLocalCache
            ? `Offline/Partial sync — showing cached data${cachedSyncTime ? ` (Last synced: ${cachedSyncTime})` : ''}.`
            : `Could not load: ${failed.join(', ')}.`
        );
      }
    } catch (err) {
      if (seq !== requestSeq.current) return;
      void err;
      if (hasLocalCache) {
        setLoadError(`Offline Mode — Showing cached data${cachedSyncTime ? ` (Last synced: ${cachedSyncTime})` : ''}.`);
      } else {
        setLoadError('Could not reach the server.');
      }
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [activeCompany, glAccountFilter, glPartyFilter, fromDate, toDate, stockItemFilter]);

  const handleCompanyChange = (comp: any) => {
    setActiveCompany(comp);
    const sym =
      comp.currency_symbol ||
      comp.symbol ||
      (String(comp.name).includes('CAD') || String(comp.name).includes('USD') || String(comp.name).includes('$') ? '$' : '₹');
    localStorage.setItem('active_company', JSON.stringify(comp));
    localStorage.setItem('active_company_id', comp.id.toString());
    localStorage.setItem('active_company_symbol', sym);
    setActiveTab('menu');
    void loadData(comp.id);
  };

  useEffect(() => {
    const cid = activeCompany?.id || localStorage.getItem('active_company_id');
    if (isAuthenticated && cid) {
      void loadData(cid);
    }
  }, [isAuthenticated, activeCompany?.id, loadData]);

  useEffect(() => {
    const cid = activeCompany?.id || localStorage.getItem('active_company_id');
    if (isAuthenticated && cid && activeTab) {
      void loadData(cid);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  useEffect(() => {
    if (showInvoiceModal || showPurchaseModal || showItemModal) {
      const compId = activeCompany?.id || localStorage.getItem('active_company_id') || '';
      const compParam = compId ? `company_id=${compId}` : '';
      fetch(`${API_BASE}/stock/items/?${compParam}`)
        .then(r => (r.ok ? r.json() : null))
        .then(data => {
          if (Array.isArray(data)) setItems([...data].sort((a: any, b: any) => b.id - a.id));
          else if (data && Array.isArray(data.results)) setItems([...data.results].sort((a: any, b: any) => b.id - a.id));
        })
        .catch(() => {});
    }
  }, [showInvoiceModal, showPurchaseModal, showItemModal, activeCompany]);

  const handleDeleteInvoice = async (id: number, invNo: string) => {
    if (!window.confirm(`Delete Sales Invoice #${invNo}?`)) return;
    try {
      const res = await fetch(`${API_BASE}/selling/invoices/${id}/`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to delete invoice');
      void loadData();
    } catch (err: unknown) { alert(getErrorMessage(err)); }
  };

  const handleDeletePurchase = async (id: number, billNo: string) => {
    if (!window.confirm(`Delete Purchase Bill #${billNo}?`)) return;
    try {
      const res = await fetch(`${API_BASE}/buying/invoices/${id}/`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to delete purchase bill');
      void loadData();
    } catch (err: unknown) { alert(getErrorMessage(err)); }
  };

  const handleDeletePayment = async (id: number, voucherNo: string) => {
    if (!window.confirm(`Delete Payment Entry #${voucherNo}?`)) return;
    try {
      const res = await fetch(`${API_BASE}/accounts/payments/${id}/`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Failed to delete payment entry');
      void loadData();
    } catch (err: unknown) { alert(getErrorMessage(err)); }
  };

  const handleSaveCustomer = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try {
      const activeCompanyId = activeCompany?.id || localStorage.getItem('active_company_id');
      const compParam = activeCompanyId ? `?company_id=${activeCompanyId}` : '';
      const url = editingId
        ? `${API_BASE}/selling/customers/${editingId}/${compParam}`
        : `${API_BASE}/selling/customers/${compParam}`;
      const method = editingId ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...customerForm,
          company: activeCompanyId ? parseInt(String(activeCompanyId), 10) : undefined
        })
      });

      if (!res.ok) {
        let msg = 'Failed to save customer';
        try {
          const errData = await res.json();
          if (errData && Object.keys(errData).length > 0) {
            msg = typeof errData === 'string' ? errData : JSON.stringify(errData);
          }
        } catch {
          msg = `Server error (${res.status}: ${res.statusText})`;
        }
        throw new Error(msg);
      }

      setShowCustomerModal(false);
      setEditingId(null);
      void loadData();
    } catch (err: unknown) {
      alert(getErrorMessage(err));
    }
  };

  const pendingApprovalsCount = 
    invoices.filter(i => i.status !== 'Approved' && i.status !== 'Rejected' && !String(i.invoice_number || '').toUpperCase().startsWith('PI-')).length + 
    purchases.filter(p => p.status !== 'Approved' && p.status !== 'Rejected').length;

  const handleSaveSupplier = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try {
      const activeCompanyId = activeCompany?.id || localStorage.getItem('active_company_id');
      const compParam = activeCompanyId ? `?company_id=${activeCompanyId}` : '';
      const url = editingId
        ? `${API_BASE}/buying/suppliers/${editingId}/${compParam}`
        : `${API_BASE}/buying/suppliers/${compParam}`;
      const method = editingId ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...supplierForm,
          company: activeCompanyId ? parseInt(String(activeCompanyId), 10) : undefined
        })
      });

      if (!res.ok) {
        let msg = 'Failed to save supplier';
        try {
          const errData = await res.json();
          if (errData && Object.keys(errData).length > 0) {
            msg = typeof errData === 'string' ? errData : JSON.stringify(errData);
          }
        } catch {
          msg = `Server error (${res.status}: ${res.statusText})`;
        }
        throw new Error(msg);
      }

      setShowSupplierModal(false);
      setEditingId(null);
      void loadData();
    } catch (err: unknown) {
      alert(getErrorMessage(err));
    }
  };

  const handleSaveItem = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try {
      const activeCompanyId = activeCompany?.id || localStorage.getItem('active_company_id');
      const compParam = activeCompanyId ? `?company_id=${activeCompanyId}` : '';
      const url = editingId
        ? `${API_BASE}/stock/items/${editingId}/${compParam}`
        : `${API_BASE}/stock/items/${compParam}`;
      const method = editingId ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...itemForm,
          company: activeCompanyId ? parseInt(String(activeCompanyId), 10) : undefined,
          alt_unit: ((itemForm as any).alt_unit || '').trim(),
          conversion_factor: parseFloat((itemForm as any).conversion_factor) || 1,
          standard_rate: parseFloat(itemForm.standard_rate) || 0,
          selling_rate: parseFloat((itemForm as any).selling_rate) || 0,
          current_stock: parseFloat(itemForm.current_stock) || 0
        })
      });

      if (!res.ok) {
        let msg = 'Failed to save item';
        try {
          const errData = await res.json();
          if (errData && Object.keys(errData).length > 0) {
            msg = typeof errData === 'string' ? errData : JSON.stringify(errData);
          }
        } catch {
          msg = `Server error (${res.status}: ${res.statusText})`;
        }
        throw new Error(msg);
      }

      try {
        const savedItem = await res.json();
        if (savedItem && savedItem.id) {
          setItems(prev => {
            const exists = prev.some(x => x.id === savedItem.id);
            return exists ? prev.map(x => (x.id === savedItem.id ? savedItem : x)) : [...prev, savedItem];
          });
        }
      } catch {}
      setShowItemModal(false);
      setEditingId(null);
      void loadData();
    } catch (err: unknown) {
      alert(getErrorMessage(err));
    }
  };

  const buildLines = (lines: LineForm[]) =>
    lines.map(l => {
      const quantity = parseFloat(l.quantity) || 0;
      const isFoc = Boolean(l.is_foc);
      const rate = isFoc ? 0 : (parseFloat(l.rate) || 0);
      const discPct = isFoc ? 0 : (parseFloat(l.discount_percentage || '0') || 0);
      const base = quantity * rate;
      const discAmt = (base * discPct) / 100;
      const netAmount = Math.max(0, base - discAmt);

      return {
        item: parseInt(l.item_id, 10), ...((l as any).hsn_code ? { hsn_code: (l as any).hsn_code } : {}),
        ...(l.billed_unit ? { billed_unit: l.billed_unit } : {}),
        quantity,
        rate,
        discount_percentage: discPct,
        discount_amount: parseFloat(discAmt.toFixed(2)),
        is_foc: isFoc,
        amount: parseFloat(netAmount.toFixed(2))
      };
    });

  const validateLines = (lines: LineForm[]): boolean => {
    const invalid = lines.some(l => !l.item_id || !(parseFloat(l.quantity) > 0) || !(parseFloat(l.rate) >= 0));
    if (invalid) { alert('Each line needs an item, a quantity above zero and a rate.'); return false; }
    return true;
  };

  const sumLines = (lines: LineForm[]) =>
    lines.reduce((sum, l) => {
      if (l.is_foc) return sum;
      const qty = parseFloat(l.quantity) || 0;
      const rate = parseFloat(l.rate) || 0;
      const base = qty * rate;
      const discPct = parseFloat(l.discount_percentage || '0') || 0;
      const discAmt = (base * discPct) / 100;
      return sum + Math.max(0, base - discAmt);
    }, 0);

  const handleSaveJournalEntry = async (payload: JournalEntryPayload) => {
    const res = await fetch(`${API_BASE}/accounts/journal-entries/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'Failed to save Journal Entry');
    }
    void loadData();
  };

  const handleSaveInvoice = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!invoiceForm.customer_id || invoiceForm.lines.length === 0) {
      alert('Please select a customer and add at least one item.');
      return;
    }

    const selectedCustomer = customers.find((c: any) => c.id.toString() === invoiceForm.customer_id.toString());
    const customerName = selectedCustomer ? selectedCustomer.customer_name : '';

    const lineItems = buildLines(invoiceForm.lines);
    const net = sumLines(invoiceForm.lines);
    const taxRate = parseFloat(invoiceForm.tax_rate) || 0;
    const tax = (net * taxRate) / 100;
    const adj = parseFloat((invoiceForm as any).adjustment) || 0;
    const grand = net + tax + adj;

    const payload = {
      invoice_type: (invoiceForm as any).invoice_type || 'SALES',
      party_challan_no: (invoiceForm as any).party_challan_no || '',
      invoice_number: invoiceForm.invoice_number,
      customer: parseInt(invoiceForm.customer_id, 10),
      customer_name: customerName,
      company: activeCompany?.id || localStorage.getItem('active_company_id'),
      posting_date: invoiceForm.posting_date,
      due_date: invoiceForm.due_date,
      tax_rate: taxRate.toFixed(2),
      net_total: net.toFixed(2),
      tax_amount: tax.toFixed(2),
      adjustment: adj.toFixed(2),
      grand_total: grand.toFixed(2),
      status: 'Draft',
      items: lineItems
    };

    const unitParam = activeUnitId && activeUnitId !== 'all' ? `?unit_id=${activeUnitId}` : '';
    const url = editingId
      ? `${API_BASE}/selling/invoices/${editingId}/${unitParam}`
      : `${API_BASE}/selling/invoices/${unitParam}`;
    const method = editingId ? 'PUT' : 'POST';

    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(JSON.stringify(errData));
      }

      setShowInvoiceModal(false);
      setEditingId(null);
      void loadData();
    } catch (err: unknown) {
      const compId = Number(activeCompany?.id || localStorage.getItem('active_company_id') || 0);
      if (compId && isNetworkFailure(err)) {
        const queued = await enqueueOfflineVoucher({
          companyId: compId,
          unitId: activeUnitId,
          voucherType: 'SALES_INVOICE',
          endpoint: url,
          method,
          payload,
        });
        setInvoices(prev => [
          {
            ...payload,
            id: -Date.now(),
            invoice_number: `${payload.invoice_number} (QUEUED)`,
            status: 'Queued Offline',
            amount: net,
          } as any,
          ...prev,
        ]);
        setShowInvoiceModal(false);
        setEditingId(null);
        alert(`Offline: Sales Invoice saved to sync queue (${queued.localRef}). It will auto-sync when internet returns.`);
        return;
      }
      alert(getErrorMessage(err));
    }
  };

  const handleSavePurchase = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const selSupp = suppliers.find(s => s.id === parseInt(purchaseForm.supplier_id, 10));
    if (!selSupp) { alert('Select a supplier'); return; }
    if (!validateLines(purchaseForm.lines)) return;

    const lineItems = buildLines(purchaseForm.lines);
    const net = sumLines(purchaseForm.lines);
    const tax = (net * (parseFloat(purchaseForm.tax_rate) || 0)) / 100;
    const url = editingId ? `${API_BASE}/buying/invoices/${editingId}/` : `${API_BASE}/buying/invoices/`;
    const method = editingId ? 'PUT' : 'POST';
    const purchasePayload = {
      bill_number: purchaseForm.bill_number,
      supplier: selSupp.id,
      supplier_name: selSupp.supplier_name,
      company: activeCompany?.id || localStorage.getItem('active_company_id'),
      posting_date: purchaseForm.posting_date,
      due_date: purchaseForm.due_date,
      net_total: net.toFixed(2),
      tax_amount: tax.toFixed(2),
      grand_total: (net + tax).toFixed(2),
      status: purchaseForm.status,
      items: lineItems
    };
    try {
      const res = await fetch(url, {
        method, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(purchasePayload)
      });
      if (!res.ok) throw new Error('Failed to save purchase bill');
      setShowPurchaseModal(false);
      setEditingId(null);
      void loadData();
    } catch (err: unknown) {
      const compId = Number(activeCompany?.id || localStorage.getItem('active_company_id') || 0);
      if (compId && isNetworkFailure(err)) {
        const queued = await enqueueOfflineVoucher({
          companyId: compId,
          unitId: activeUnitId,
          voucherType: 'PURCHASE_INVOICE',
          endpoint: url,
          method,
          payload: purchasePayload,
        });
        setPurchases(prev => [
          {
            ...purchasePayload,
            id: -Date.now(),
            bill_number: `${purchasePayload.bill_number} (QUEUED)`,
            status: 'Queued Offline',
            amount: net,
          } as any,
          ...prev,
        ]);
        setShowPurchaseModal(false);
        setEditingId(null);
        alert(`Offline: Purchase Bill saved to sync queue (${queued.localRef}). It will auto-sync when internet returns.`);
        return;
      }
      alert(getErrorMessage(err));
    }
  };

  const handleSavePayment = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const amount = parseFloat(paymentForm.paid_amount);
    if (!paymentForm.party_name || !amount || amount <= 0) { alert('Enter valid party and amount'); return; }
    const partyType = paymentForm.payment_type === 'Receive' ? 'Customer' : 'Supplier';
    const url = editingId ? `${API_BASE}/accounts/payments/${editingId}/` : `${API_BASE}/accounts/payments/`;
    const method = editingId ? 'PUT' : 'POST';
    const rawBankId = (paymentForm as any).bank_account;
    const defaultUnitBank = bankAccountsList.find((b: any) => String(b.unit_id || '') === String(activeUnitId));
    const resolvedBankId = rawBankId
      ? Number(rawBankId)
      : (paymentForm.mode_of_payment === 'Bank' || paymentForm.mode_of_payment === 'Cheque') && defaultUnitBank
        ? Number(defaultUnitBank.id)
        : null;
    const paymentPayload = {
      ...paymentForm,
      bank_account: resolvedBankId,
      company: activeCompany?.id || localStorage.getItem('active_company_id'),
      party_type: partyType,
      paid_amount: amount.toFixed(2)
    };
    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(paymentPayload)
      });
      if (!res.ok) throw new Error('Payment failed');
      setShowPaymentModal(false);
      setEditingId(null);
      void loadData();
    } catch (err: unknown) {
      const compId = Number(activeCompany?.id || localStorage.getItem('active_company_id') || 0);
      if (compId && isNetworkFailure(err)) {
        const queued = await enqueueOfflineVoucher({
          companyId: compId,
          unitId: activeUnitId,
          voucherType: 'PAYMENT',
          endpoint: url,
          method,
          payload: paymentPayload,
        });
        setPayments(prev => [
          {
            ...paymentPayload,
            id: -Date.now(),
            voucher_no: `${paymentPayload.voucher_no} (QUEUED)`,
          } as any,
          ...prev,
        ]);
        setShowPaymentModal(false);
        setEditingId(null);
        alert(`Offline: Payment Entry saved to sync queue (${queued.localRef}). It will auto-sync when internet returns.`);
        return;
      }
      alert(getErrorMessage(err));
    }
  };

  const allPartyNames = Array.from(new Set([
    ...customers.map(c => c.customer_name),
    ...suppliers.map(s => s.supplier_name)
  ]));

  const totalDebit = glEntries.reduce((sum, r) => sum + Number(r.debit), 0);
  const totalCredit = glEntries.reduce((sum, r) => sum + Number(r.credit), 0);
  const closingBalance = glEntries.length > 0 ? glEntries[glEntries.length - 1].balance : 0;

  const invoiceNet = sumLines(invoiceForm.lines);
  const invoiceTax = (invoiceNet * (parseFloat(invoiceForm.tax_rate) || 0)) / 100;
  const invoiceAdj = parseFloat((invoiceForm as any).adjustment) || 0;
  const purchaseNet = sumLines(purchaseForm.lines);
  const purchaseTax = (purchaseNet * (parseFloat(purchaseForm.tax_rate) || 0)) / 100;
  const salesStatusMap = getSalesPaymentStatusMap(invoices, payments);
  const purchaseStatusMap = getPurchasePaymentStatusMap(purchases, payments);
  const modalSalesStatusMap = getSalesPaymentStatusMap(
    modalAllInvoices.length > 0 ? modalAllInvoices : invoices,
    modalAllPayments.length > 0 ? modalAllPayments : payments
  );
  const modalPurchaseStatusMap = getPurchasePaymentStatusMap(
    modalAllPurchases.length > 0 ? modalAllPurchases : purchases,
    modalAllPayments.length > 0 ? modalAllPayments : payments
  );

  const filteredInvoices = invoices.filter(inv =>
    String(inv?.invoice_number || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
    String(inv?.customer_name || "").toLowerCase().includes(searchQuery.toLowerCase())
  );

  const filteredPurchases = purchases.filter(pur =>
    String(pur?.bill_number || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
    String(pur?.supplier_name || "").toLowerCase().includes(searchQuery.toLowerCase())
  );

  const filteredItems = items.filter(it =>
    String(it?.item_name || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
    String(it?.item_code || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
    it.category.toLowerCase().includes(searchQuery.toLowerCase())
  );

  // --- CONDITIONAL RENDERS AFTER ALL HOOKS (Prevents Blank Page on Logout/Login) ---
  if (!isAuthenticated) {
    return <Login />;
  }

  if (!activeCompany) {
    return (
      <>
        <CompanyGateway
          companies={companies}
          onSelectCompany={handleCompanyChange}
          onQuit={() => setShowQuitModal(true)}
          userName={user?.first_name || user?.username}
          onRefreshCompanies={async () => {
            try {
              const token = localStorage.getItem('access_token');
              const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
              const params = new URLSearchParams();
              if (user?.id) params.append('user_id', String(user.id));
              if (user?.username) params.append('username', user.username);
              const r = await fetch(`${API_BASE}/accounts/companies/?${params.toString()}`, { headers });
              if (r.ok) {
                const list = await r.json();
                setCompanies(Array.isArray(list) ? list : []);
              }
            } catch {}
          }}
        />
        <QuitConfirmModal
          isOpen={showQuitModal}
          onConfirm={() => {
            setShowQuitModal(false);
            handleCleanLogout();
          }}
          onCancel={() => setShowQuitModal(false)}
        />
      </>
    );
  }

  if (user && !profileGate.checked) {
    return (
      <div style={{ minHeight: '100vh', background: '#0f172a', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'sans-serif', fontSize: '14px' }}>
        Verifying profile approval status...
      </div>
    );
  }

  if (user && !profileGate.verified) {
    return (
      <div style={{ minHeight: '100vh', background: '#0f172a', fontFamily: 'sans-serif' }}>
        <UserProfileModal
          isOpen={true}
          onClose={() => {}}
          lockedMode={true}
          hasPendingProfile={profileGate.pending}
          onRefreshStatus={checkProfileVerificationStatus}
          onLogout={handleCleanLogout}
        />
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', height: '100vh', fontFamily: 'sans-serif', background: '#f8fafc', color: '#0f172a' }}>
      <main style={{ flex: 1, minWidth: 0, padding: 0, overflowY: 'auto' }}>
        <header
          className="no-print"
          style={{
            position: 'sticky', top: 0, left: 0, right: 0, zIndex: 100, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', padding: '6px clamp(12px, 2vw, 24px)', background: '#ffffff', borderBottom: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <button
              type="button"
              onClick={handleStepBack}
              title={activeTab === 'menu' ? 'Back to Company Gateway (Esc)' : 'Back to Module Menu (Esc)'}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '5px 11px',
                borderRadius: '6px',
                border: '1px solid #93c5fd',
                background: '#eff6ff',
                color: '#1d4ed8',
                cursor: 'pointer',
                fontWeight: 700,
                fontSize: '12.5px',
              }}
            >
              <span>←</span>
              <span>{activeTab === 'menu' ? 'Companies' : 'Menu'}</span>
              <span
                style={{
                  fontSize: '10px',
                  background: '#dbeafe',
                  color: '#1e40af',
                  padding: '1px 5px',
                  borderRadius: '4px',
                  fontWeight: 800,
                }}
              >
                Esc
              </span>
            </button>
            <span style={{ fontSize: '15px', fontWeight: 800, color: '#0f172a', letterSpacing: '0.3px' }}>
              {activeTab === 'menu' ? 'GATEWAY MENU' : activeTab.toUpperCase().replace(/[-_]/g, ' ')}
            </span>
            {activeTab === 'menu' && <AppVersionBanner inline />}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', position: 'relative' }}>
            {(() => {
              const uAny: any = user || {};
              const rUpper = String(uAny.role || '').trim().toUpperCase();
              const rNorm = rUpper.replace(/\s+/g, '_');
              const isAdminOrHO = Boolean(
                uAny.is_superuser ||
                uAny.is_staff ||
                rUpper === 'ADMIN' ||
                rUpper === 'SUPERADMIN' ||
                rUpper === 'HO' ||
                rUpper.includes('HEAD OFFICE') ||
                rUpper.includes('HEADOFFICE') ||
                businessUnits.find((u: any) => String(u.id) === String(activeUnitId))?.unit_type === 'HO'
              );
              const canSeeFundBell = Boolean(
                isAdminOrHO ||
                ['ADMIN', 'OWNER', 'SUPERADMIN', 'GM', 'CEO', 'CA', 'HEADOFFICE_(CA)', 'HEADOFFICE_CA', 'ACCOUNTS', 'ACCOUNTANT', 'ACCOUNTS_&_TREASURY'].includes(rNorm)
              );
              const canApproveInBell = Boolean(
                uAny.is_superuser || uAny.is_staff ||
                ['ADMIN', 'OWNER', 'SUPERADMIN', 'GM', 'CEO', 'CA', 'MANAGER', 'HEADOFFICE_(CA)', 'HEADOFFICE_CA'].includes(rNorm)
              );
              const canTransferInBell = Boolean(
                uAny.is_superuser || uAny.is_staff ||
                ['ADMIN', 'OWNER', 'SUPERADMIN', 'CA', 'HEADOFFICE_(CA)', 'HEADOFFICE_CA', 'ACCOUNTS', 'ACCOUNTANT', 'ACCOUNTS_&_TREASURY'].includes(rNorm)
              );
              const hoSourceBanks = bankAccountsList.filter(
                (bk: any) => !bk.unit_id || String(bk.unit_name || '').toLowerCase().includes('head office')
              );
              const bellBanks = hoSourceBanks.length > 0 ? hoSourceBanks : bankAccountsList;
              const assignedUnitObj = businessUnits.find((u: any) => String(u.id) === String(activeUnitId));
              return (
                <>
                  {activeCompany && businessUnits.length > 0 && !isAdminOrHO && assignedUnitObj && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#eff6ff', border: '1px solid #93c5fd', padding: '5px 10px', borderRadius: '6px' }}>
                      <span style={{ fontSize: '11px', fontWeight: 700, color: '#1d4ed8' }}>DIVISION:</span>
                      <span style={{ fontSize: '12px', fontWeight: 700, color: '#0f172a' }}>{assignedUnitObj.name}</span>
                    </div>
                  )}

                  {activeCompany && businessUnits.length > 0 && isAdminOrHO && activeTab !== 'menu' && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#f1f5f9', border: '1px solid #cbd5e1', padding: '5px 10px', borderRadius: '6px' }}>
                      <span style={{ fontSize: '11px', fontWeight: 700, color: '#475569' }}>DIVISION:</span>
                      <span style={{ fontSize: '12px', fontWeight: 700, color: '#0f172a' }}>
                        {activeUnitId === 'all' ? 'All Divisions (Consolidated)' : (assignedUnitObj?.name || 'All Divisions')}
                      </span>
                    </div>
                  )}

                  {activeCompany && businessUnits.length > 0 && isAdminOrHO && activeTab === 'menu' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#eff6ff', border: '1px solid #93c5fd', padding: '5px 10px', borderRadius: '6px' }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: '#1d4ed8' }}>DIVISION:</span>
                <select
                  value={activeUnitId}
                  onChange={(e) => {
                    const val = e.target.value;
                    localStorage.setItem('active_unit_id', val);
                    setActiveUnitId(val);
                    if (activeCompany?.id) {
                      fetch(`${API_BASE}/accounts/bank-accounts/?company_id=${activeCompany.id}&unit_id=${val}`)
                        .then((r) => (r.ok ? r.json() : []))
                        .then((b) => setBankAccountsList(Array.isArray(b) ? b : []))
                        .catch(() => {});
                      void loadData(activeCompany.id);
                    }
                  }}
                  style={{ fontSize: '12px', fontWeight: 700, color: '#0f172a', background: 'transparent', border: 'none', outline: 'none', cursor: 'pointer' }}
                >
                  {(uAny.is_superuser || uAny.is_staff || rUpper === 'ADMIN' || rUpper === 'SUPERADMIN') && (
                    <option value="all">All Divisions (Consolidated)</option>
                  )}
                  {businessUnits.map((u: any) => (
                    <option key={u.id} value={String(u.id)}>
                      {u.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => { setNewUnitName(''); setNewUnitType('MANUFACTURING'); setShowAddUnitModal(true); }}
                  title="Add New Manufacturing Unit or Branch"
                  style={{ background: '#1d4ed8', color: '#fff', border: 'none', borderRadius: '4px', padding: '2px 7px', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                >
                  + Unit
                </button>
              </div>
            )}

            {activeCompany && canSeeFundBell && (
              <div style={{ position: 'relative' }}>
                <button
                  type="button"
                  onClick={() => {
                    setShowNotifDropdown((prev) => !prev);
                    void fetchLiveNotifications();
                  }}
                  title="Division Lumpsum Fund & Expense Notifications"
                  style={{
                    position: 'relative',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: '36px',
                    height: '36px',
                    borderRadius: '8px',
                    border: '1px solid #cbd5e1',
                    background: liveNotifications.length > 0 ? '#fef3c7' : '#f8fafc',
                    color: liveNotifications.length > 0 ? '#b45309' : '#334155',
                    cursor: 'pointer',
                  }}
                >
                  <Bell size={17} />
                  {liveNotifications.length > 0 && (
                    <span
                      style={{
                        position: 'absolute',
                        top: '-5px',
                        right: '-5px',
                        background: '#dc2626',
                        color: '#fff',
                        fontSize: '10px',
                        fontWeight: 800,
                        borderRadius: '999px',
                        padding: '1px 5px',
                        border: '1.5px solid #fff',
                      }}
                    >
                      {liveNotifications.length}
                    </span>
                  )}
                </button>

                {showNotifDropdown && (
                  <div
                    style={{
                      position: 'absolute',
                      right: 0,
                      top: '44px',
                      width: '390px',
                      maxWidth: '92vw',
                      background: '#fff',
                      borderRadius: '10px',
                      border: '1px solid #cbd5e1',
                      boxShadow: '0 12px 24px rgba(15,23,42,0.16)',
                      zIndex: 1200,
                      overflow: 'hidden',
                    }}
                  >
                    <div style={{ padding: '10px 14px', background: '#0f172a', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '12.5px', fontWeight: 700 }}>
                        Division Fund &amp; Expense Alerts ({liveNotifications.length} Open)
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowNotifDropdown(false);
                          setActiveTab('petty_cash' as any);
                        }}
                        style={{ background: '#0284c7', color: '#fff', border: 'none', borderRadius: '5px', padding: '3px 8px', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                      >
                        Open Hub
                      </button>
                    </div>

                    {bellBanks.length > 0 && canTransferInBell && (
                      <div style={{ padding: '7px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px' }}>
                        <span style={{ fontWeight: 700, color: '#475569' }}>HO Source Bank:</span>
                        <select
                          value={notifBankId || String(bellBanks[0]?.id || '')}
                          onChange={(e) => setNotifBankId(e.target.value)}
                          style={{ flex: 1, padding: '3px 6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '11px' }}
                        >
                          {bellBanks.map((bk: any) => (
                            <option key={bk.id} value={String(bk.id)}>
                              {bk.account_name} {bk.unit_name ? `[${bk.unit_name}]` : '[HO]'}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div style={{ maxHeight: '360px', overflowY: 'auto' }}>
                      {liveNotifications.length === 0 && completedNotifications.length === 0 ? (
                        <div style={{ padding: '20px', textAlign: 'center', color: '#64748b', fontSize: '12.5px' }}>
                          No pending fund or expense alerts.
                        </div>
                      ) : (
                        <>
                          {liveNotifications.map((n: any) => {
                            const canPayHere = canTransferInBell && n.request_type !== 'MATERIAL_PURCHASE';
                            const isOpenForApproval = n.status === 'OPEN' || n.status === 'RECONFIRM_NEEDED';
                            return (
                              <div key={n.id} style={{ padding: '10px 14px', borderBottom: '1px solid #f1f5f9', fontSize: '12px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, color: '#0f172a', gap: '6px' }}>
                                  <span>{n.from_unit_name} • {n.request_type === 'PETTY_TOPUP' ? 'LUMPSUM FUND' : n.request_type}</span>
                                  <span style={{ color: '#0284c7', whiteSpace: 'nowrap' }}>{currencySymbol}{Number(n.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                                </div>
                                <div style={{ color: '#334155', margin: '3px 0' }}>{n.title}</div>
                                <div style={{ fontSize: '10.5px', color: '#64748b' }}>
                                  {n.request_no} • {n.posting_date} • Status: <strong>{n.status}</strong>
                                  {n.approved_by_name ? ` • Approved by ${n.approved_by_name}` : ''}
                                </div>
                                <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '6px' }}>
                                  {isOpenForApproval && canApproveInBell && (
                                    <button
                                      type="button"
                                      onClick={() => void handleQuickNotifApprove(n.id)}
                                      style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', padding: '4px 9px', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                                    >
                                      <CheckCircle size={12} /> Approve
                                    </button>
                                  )}
                                  {Array.isArray(n.line_items) && n.line_items.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => openNotifReviewModal(n)}
                                      style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', background: '#fef3c7', color: '#92400e', border: '1px solid #f59e0b', borderRadius: '4px', padding: '4px 7px', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                                    >
                                      Review / Edit
                                    </button>
                                  )}
                                  {canPayHere && (
                                    <>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px', width: '100%', marginTop: '2px', marginBottom: '2px' }}>
                                        <span style={{ fontSize: '11px', fontWeight: 700, color: '#334155' }}>Transfer {currencySymbol}:</span>
                                        <input
                                          type="number"
                                          step="0.01"
                                          value={notifCustomAmounts[n.id] ?? String(n.amount || '')}
                                          onChange={(e) => setNotifCustomAmounts((prev) => ({ ...prev, [n.id]: e.target.value }))}
                                          style={{ width: '120px', padding: '3px 6px', borderRadius: '4px', border: '1px solid #94a3b8', fontSize: '11.5px', fontWeight: 700 }}
                                          title="Edit transfer amount"
                                        />
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => void handleQuickNotifPay(n.id, 'FUND_UNIT_BANK')}
                                        title="Transfer funds from HO Bank to this Division's allocated Bank Account"
                                        style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', background: '#16a34a', color: '#fff', border: 'none', borderRadius: '4px', padding: '4px 9px', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                                      >
                                        Transfer to Unit Bank
                                      </button>
                                      {n.request_type !== 'PETTY_TOPUP' && (
                                        <button
                                          type="button"
                                          onClick={() => void handleQuickNotifPay(n.id, 'CASH')}
                                          style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '4px', padding: '4px 8px', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                                        >
                                          Pay Cash
                                        </button>
                                      )}
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                          {completedNotifications.length > 0 && (
                            <div style={{ background: '#f0fdf4', borderTop: '1px solid #bbf7d0' }}>
                              <div style={{ padding: '6px 14px', fontSize: '10.5px', fontWeight: 800, color: '#166534', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                                Recent Completed / Paid Transfers
                              </div>
                              {completedNotifications.map((c: any) => (
                                <div key={`done_${c.id}`} style={{ padding: '8px 14px', borderTop: '1px solid #dcfce7', fontSize: '11.5px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                                  <div>
                                    <div style={{ fontWeight: 700, color: '#14532d' }}>
                                      <span style={{ background: '#16a34a', color: '#fff', padding: '1px 5px', borderRadius: '4px', fontSize: '9.5px', marginRight: '5px' }}>PAID</span>
                                      {c.from_unit_name} • {c.request_no} ({currencySymbol}{Number(c.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})
                                    </div>
                                    <div style={{ color: '#15803d', fontSize: '10.5px', marginTop: '2px' }}>
                                      Completed by <strong>{c.resolved_by || 'Accounts Dept'}</strong>{c.resolved_at ? ` • ${c.resolved_at}` : ''}{c.payment_mode ? ` • ${c.payment_mode}` : ''}
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => void handleDismissCompletedNotif(c.id)}
                                    title="Clear notification"
                                    style={{ background: '#fff', color: '#15803d', border: '1px solid #86efac', borderRadius: '4px', padding: '2px 7px', fontSize: '10.5px', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
                                  >
                                    Clear
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {reviewingNotif && (
              <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1300 }}>
                <div style={{ background: '#fff', borderRadius: '12px', width: '820px', maxWidth: '96vw', maxHeight: '90vh', overflowY: 'auto', padding: '20px', boxSizing: 'border-box' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                    <h3 style={{ margin: 0, fontSize: '16.5px', color: '#0f172a' }}>
                      HO Review &amp; Verification — {reviewingNotif.request_no} ({reviewingNotif.from_unit_name})
                    </h3>
                    <button type="button" onClick={() => setReviewingNotif(null)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: '#64748b' }}>
                      <X size={18} />
                    </button>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: '10px', marginBottom: '12px' }}>
                    <div>
                      <label style={{ fontSize: '11.5px', fontWeight: 700, color: '#334155' }}>Sheet Title</label>
                      <input
                        type="text"
                        value={reviewNotifTitle}
                        onChange={(e) => setReviewNotifTitle(e.target.value)}
                        style={{ width: '100%', padding: '7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', fontSize: '12.5px', boxSizing: 'border-box' }}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: '11.5px', fontWeight: 700, color: '#334155' }}>HO / Division Remarks</label>
                      <input
                        type="text"
                        value={reviewNotifDetails}
                        onChange={(e) => setReviewNotifDetails(e.target.value)}
                        style={{ width: '100%', padding: '7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', fontSize: '12.5px', boxSizing: 'border-box' }}
                      />
                    </div>
                  </div>

                  <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px', marginBottom: '12px' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                      <thead>
                        <tr style={{ background: '#f1f5f9', textAlign: 'left', color: '#334155' }}>
                          <th style={{ padding: '8px' }}>Worker / Item</th>
                          <th style={{ padding: '8px' }}>Payout Mode</th>
                          <th style={{ padding: '8px' }}>Bank A/C / UPI / Note</th>
                          {reviewingNotif.request_type === 'SALARY' && (
                            <>
                              <th style={{ padding: '8px', textAlign: 'right' }}>Gross</th>
                              <th style={{ padding: '8px', textAlign: 'right' }}>PF</th>
                              <th style={{ padding: '8px', textAlign: 'right' }}>PT</th>
                              <th style={{ padding: '8px', textAlign: 'right' }}>ESI</th>
                            </>
                          )}
                          <th style={{ padding: '8px', textAlign: 'right' }}>Net Pay</th>
                        </tr>
                      </thead>
                      <tbody>
                        {reviewNotifRows.map((row, idx) => {
                          const gross = Number(row.gross_amount || row.amount || 0);
                          const net = reviewingNotif.request_type === 'SALARY'
                            ? Math.max(0, gross - Number(row.pf || 0) - Number(row.pt || 0) - Number(row.esi || 0) - Number(row.other_deductions || 0))
                            : Number(row.amount || 0);
                          return (
                            <tr key={idx} style={{ borderTop: '1px solid #e2e8f0' }}>
                              <td style={{ padding: '6px 8px', fontWeight: 600 }}>{row.worker_name || row.item_name}</td>
                              <td style={{ padding: '6px 8px' }}>
                                <select
                                  value={row.payout_mode}
                                  onChange={(e) => {
                                    const copy = [...reviewNotifRows];
                                    copy[idx].payout_mode = e.target.value;
                                    setReviewNotifRows(copy);
                                  }}
                                  style={{ padding: '4px 6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '11.5px', fontWeight: 700 }}
                                >
                                  <option value="BANK">Bank Transfer</option>
                                  <option value="UPI">UPI</option>
                                  <option value="CASH">Cash</option>
                                </select>
                              </td>
                              <td style={{ padding: '6px 8px' }}>
                                <input
                                  type="text"
                                  placeholder="A/C No., UPI ID or Note"
                                  value={row.account_details || ''}
                                  onChange={(e) => {
                                    const copy = [...reviewNotifRows];
                                    copy[idx].account_details = e.target.value;
                                    setReviewNotifRows(copy);
                                  }}
                                  style={{ width: '100%', minWidth: '140px', padding: '4px 6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '11.5px', boxSizing: 'border-box' }}
                                />
                              </td>
                              {reviewingNotif.request_type === 'SALARY' && (
                                <>
                                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>{currencySymbol}{gross.toFixed(2)}</td>
                                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                                    <input
                                      type="number"
                                      value={row.pf ?? 0}
                                      onChange={(e) => {
                                        const copy = [...reviewNotifRows];
                                        copy[idx].pf = Number(e.target.value || 0);
                                        setReviewNotifRows(copy);
                                      }}
                                      style={{ width: '62px', padding: '3px 5px', borderRadius: '4px', border: '1px solid #cbd5e1', textAlign: 'right', fontSize: '11.5px' }}
                                    />
                                  </td>
                                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                                    <input
                                      type="number"
                                      value={row.pt ?? 0}
                                      onChange={(e) => {
                                        const copy = [...reviewNotifRows];
                                        copy[idx].pt = Number(e.target.value || 0);
                                        setReviewNotifRows(copy);
                                      }}
                                      style={{ width: '56px', padding: '3px 5px', borderRadius: '4px', border: '1px solid #cbd5e1', textAlign: 'right', fontSize: '11.5px' }}
                                    />
                                  </td>
                                  <td style={{ padding: '6px 8px', textAlign: 'right' }}>
                                    <input
                                      type="number"
                                      value={row.esi ?? 0}
                                      onChange={(e) => {
                                        const copy = [...reviewNotifRows];
                                        copy[idx].esi = Number(e.target.value || 0);
                                        setReviewNotifRows(copy);
                                      }}
                                      style={{ width: '56px', padding: '3px 5px', borderRadius: '4px', border: '1px solid #cbd5e1', textAlign: 'right', fontSize: '11.5px' }}
                                    />
                                  </td>
                                </>
                              )}
                              <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700, color: '#15803d' }}>
                                {currencySymbol}{net.toFixed(2)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', background: '#f8fafc', padding: '10px 12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                    <div style={{ fontSize: '12px', fontWeight: 700 }}>
                      <span style={{ color: '#0369a1', marginRight: '12px' }}>
                        Bank/UPI: {currencySymbol}
                        {reviewNotifRows.filter((r) => r.payout_mode !== 'CASH').reduce((s, r) => {
                          const g = Number(r.gross_amount || r.amount || 0);
                          const n = reviewingNotif.request_type === 'SALARY' ? Math.max(0, g - Number(r.pf || 0) - Number(r.pt || 0) - Number(r.esi || 0) - Number(r.other_deductions || 0)) : g;
                          return s + n;
                        }, 0).toFixed(2)}
                      </span>
                      <span style={{ color: '#b45309' }}>
                        Cash: {currencySymbol}
                        {reviewNotifRows.filter((r) => r.payout_mode === 'CASH').reduce((s, r) => {
                          const g = Number(r.gross_amount || r.amount || 0);
                          const n = reviewingNotif.request_type === 'SALARY' ? Math.max(0, g - Number(r.pf || 0) - Number(r.pt || 0) - Number(r.esi || 0) - Number(r.other_deductions || 0)) : g;
                          return s + n;
                        }, 0).toFixed(2)}
                      </span>
                    </div>

                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        disabled={reviewSaving}
                        onClick={() => void handleSaveNotifReview()}
                        style={{ padding: '7px 12px', borderRadius: '6px', border: '1px solid #4f46e5', background: '#eef2ff', color: '#3730a3', fontWeight: 700, fontSize: '12px', cursor: 'pointer' }}
                      >
                        Save Edits Only
                      </button>
                      {(activeUnitId === 'all' || businessUnits.find((u: any) => String(u.id) === String(activeUnitId))?.unit_type === 'HO') && (
                        <>
                          <button
                            type="button"
                            disabled={reviewSaving}
                            onClick={() => void handleSaveNotifReview('BANK')}
                            style={{ padding: '7px 12px', borderRadius: '6px', border: 'none', background: '#16a34a', color: '#fff', fontWeight: 700, fontSize: '12px', cursor: 'pointer' }}
                          >
                            Save &amp; Approve Bank
                          </button>
                          <button
                            type="button"
                            disabled={reviewSaving}
                            onClick={() => void handleSaveNotifReview('CASH')}
                            style={{ padding: '7px 12px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', fontWeight: 700, fontSize: '12px', cursor: 'pointer' }}
                          >
                            Save &amp; Approve Cash
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeCompany && activeTab === 'menu' && (
              <div
                onClick={() => {
                  if (!isAdminOrHO) return;
                  if (activeCompany?.id) localStorage.setItem('last_active_company_id', String(activeCompany.id));
                  localStorage.removeItem('active_company');
                  localStorage.removeItem('active_company_id');
                  setActiveCompany(null);
                }}
                title={isAdminOrHO ? "Press Esc to switch company or division" : activeCompany.name}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  background: '#f8fafc',
                  border: '1px solid #cbd5e1',
                  padding: '6px 12px',
                  borderRadius: '6px',
                  cursor: isAdminOrHO ? 'pointer' : 'default',
                }}
              >
                <span style={{ fontSize: '12px', fontWeight: 700, color: '#0f172a' }}>
                  {activeCompany.name} ({activeCompany.symbol || activeCompany.currency_symbol || '₹'})
                </span>
                {isAdminOrHO && (
                  <span style={{ fontSize: '10px', fontWeight: 700, color: '#475569', background: '#e2e8f0', padding: '2px 6px', borderRadius: '4px' }}>
                    Esc
                  </span>
                )}
              </div>
            )}

            <div style={{ position: 'relative' }}>
              <button
                onClick={() => setShowUserDropdown(prev => !prev)}
                style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'center', width: '36px', height: '36px', borderRadius: '50%', background: '#10b981', color: '#ffffff', border: 'none', fontWeight: 'bold', fontSize: '13px', cursor: 'pointer', textTransform: 'uppercase'
                }}
              >
                {(user?.first_name?.[0] || user?.username?.[0] || 'U')}
              </button>

              {showUserDropdown && (
                <div style={{ position: 'absolute', right: 0, top: '46px', width: '200px', background: '#ffffff', borderRadius: '8px', border: '1px solid #e2e8f0', boxShadow: '0 10px 15px -3px rgba(0,0,0,0.1)', zIndex: 1000, overflow: 'hidden' }}>
                  <div style={{ padding: '12px 14px', borderBottom: '1px solid #f1f5f9', background: '#f8fafc' }}>
                    <div style={{ fontSize: '13px', fontWeight: 'bold', color: '#0f172a' }}>{user?.first_name || user?.username}</div>
                    <div style={{ fontSize: '11px', color: '#64748b' }}>{user?.role}</div>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', padding: '4px 0' }}>
                    <button
                      onClick={() => { setShowUserDropdown(false); setIsProfileOpen(true); }}
                      style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 14px', background: 'transparent', border: 'none', borderBottom: '1px solid #f1f5f9', textAlign: 'left', fontSize: '12px', color: '#0f172a', fontWeight: '600', cursor: 'pointer', width: '100%' }}
                    >
                      My Profile &amp; Permissions
                    </button>
                    <button onClick={handleCleanLogout} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 14px', background: 'transparent', border: 'none', textAlign: 'left', fontSize: '12px', color: '#ef4444', fontWeight: '600', cursor: 'pointer', width: '100%' }}>
                      Logout
                    </button>
                  </div>
                </div>
              )}
            </div>
                </>
              );
            })()}
          </div>
        </header>

        <div key={`${activeCompany?.id}-${activeUnitId}`} style={{ padding: 'clamp(12px, 2vw, 24px) clamp(12px, 2.2vw, 28px)', maxWidth: '100%', display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <OfflineSyncBanner
            companyId={Number(activeCompany?.id) || undefined}
            userRole={String((user as any)?.role || '')}
            onSyncComplete={() => void loadData()}
          />
          {loadError && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '12px 16px', borderRadius: '8px', background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: '13px' }}>
              <X size={16} />
              <span style={{ flex: 1 }}>{loadError}</span>
              <button onClick={() => void loadData()} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '5px 12px', borderRadius: '6px', border: '1px solid #fca5a5', background: '#fff', color: '#b91c1c', fontWeight: '600' }}>
                <RefreshCw size={13} /> Retry
              </button>
            </div>
          )}

          {loading && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#64748b', fontSize: '13px' }}>
              <RefreshCw size={14} className="spin" /> Loading data...
            </div>
          )}

          {activeTab === 'menu' && (
          <ModuleHub
            onSelectModule={(tab) => setActiveTab(tab)}
            onBackToCompanies={handleStepBack}
            user={user}
            activeCompany={activeCompany}
            pendingApprovalsCount={pendingApprovalsCount}
            activeUnitType={
              activeUnitId === 'all'
                ? 'ALL'
                : (businessUnits.find((u: any) => String(u.id) === String(activeUnitId))?.unit_type || 'ALL')
            }
          />
        )}

        {activeTab === 'selling' && (activeUnitId === 'all' || unitsLoaded) && (
            <SellingTab
                businessUnits={businessUnits}
              user={user}
              invoices={invoices}
              filteredInvoices={filteredInvoices}
              customers={customers}
              salesStatusMap={salesStatusMap}
              dashboardSummary={{ ...dashboardSummary, currency_symbol: currencySymbol }}
              gstData={gstData}
              searchQuery={searchQuery}
              setSearchQuery={setSearchQuery}
              setEditingId={setEditingId}
              setInvoiceForm={setInvoiceForm}
              setShowInvoiceModal={setShowInvoiceModal}
              setSelectedInvoiceForPrint={setSelectedInvoiceForPrint}
              handleDeleteInvoice={handleDeleteInvoice}
              voucherNavigation={voucherNavigation}
              onVoucherNavigationHandled={onVoucherNavigationHandled}
            />
          )}

          {activeTab === 'buying' && (
            <BuyingTab
              user={user}
              purchases={purchases}
              filteredPurchases={filteredPurchases}
              purchaseStatusMap={purchaseStatusMap}
              searchQuery={searchQuery}
              setSearchQuery={setSearchQuery}
              setEditingId={setEditingId}
              setPurchaseForm={setPurchaseForm}
              setShowPurchaseModal={setShowPurchaseModal}
              setSelectedPurchaseForPrint={setSelectedPurchaseForPrint}
              handleDeletePurchase={handleDeletePurchase}
              voucherNavigation={voucherNavigation}
              onVoucherNavigationHandled={onVoucherNavigationHandled}
            />
          )}

          {activeTab === 'customers' && (
            <CustomersTab
              customers={customers}
              partyOutstanding={partyOutstanding}
              setEditingId={setEditingId}
              setCustomerForm={setCustomerForm}
              setShowCustomerModal={setShowCustomerModal}
            />
          )}

          {activeTab === 'suppliers' && (
            <SuppliersTab
              suppliers={suppliers}
              partyOutstanding={partyOutstanding}
              setEditingId={setEditingId}
              setSupplierForm={setSupplierForm}
              setShowSupplierModal={setShowSupplierModal}
            />
          )}

          {activeTab === 'payments' && (
            <PaymentsTab
              payments={payments}
              setPaymentForm={setPaymentForm}
              setShowPaymentModal={setShowPaymentModal}
              setSelectedPaymentForPrint={setSelectedPaymentForPrint}
              handleDeletePayment={handleDeletePayment}
              onOpenReconciliation={() => setShowReconciliationModal(true)}
              setEditingId={setEditingId}
              voucherNavigation={voucherNavigation}
              onVoucherNavigationHandled={onVoucherNavigationHandled}
            />
          )}

          {activeTab === 'stock' && (
            <StockTab
              items={items}
              filteredItems={filteredItems}
              searchQuery={searchQuery}
              setSearchQuery={setSearchQuery}
              setEditingId={setEditingId}
              setItemForm={setItemForm}
              setShowItemModal={setShowItemModal}
            />
          )}

          {activeTab === 'stock-ledger' && (
            <StockLedgerTab
              stockLedger={stockLedger}
              items={items}
              stockItemFilter={stockItemFilter}
              setStockItemFilter={setStockItemFilter}
            />
          )}

          {activeTab === 'production' && (
            <ProductionTab
              items={items}
              activeCompany={activeCompany}
              user={user}
            />
          )}

          {activeTab === 'accounts' && (
            <AccountsTab
              activeCompanyId={activeCompany?.id}
              businessUnits={businessUnits}
              glEntries={glEntries}
              allPartyNames={allPartyNames}
              customers={customers}
              suppliers={suppliers}
              partyOutstanding={partyOutstanding}
              bankAccounts={bankAccountsList}
              invoices={invoices}
              purchases={purchases}
              payments={payments}
              glAccountFilter={glAccountFilter}
              setGlAccountFilter={setGlAccountFilter}
              glPartyFilter={glPartyFilter}
              setGlPartyFilter={setGlPartyFilter}
              fromDate={fromDate}
              setFromDate={setFromDate}
              toDate={toDate}
              setToDate={setToDate}
              totalDebit={totalDebit}
              totalCredit={totalCredit}
              closingBalance={closingBalance}
              setShowLedgerPrintModal={setShowLedgerPrintModal}
              onOpenLedgerPrint={(payload) => {
                setLedgerPrintPayload(payload);
                setShowLedgerPrintModal(true);
              }}
              onNewJournalEntry={() => setShowJournalModal(true)}
              onNavigateToVoucher={onNavigateToVoucher}
            />
          )}

          {activeTab === 'gst' && <GSTTab gstData={gstData} setShowGSTPrintModal={setShowGstModal} />}

          {activeTab === 'reports' && (
            <ReportsTab
              finance={finance}
              loading={loading}
              loadError={loadError}
              setShowFinancePrintModal={setShowFinancePrintModal}
              onDrillDown={(accountName: string) => {
                setGlAccountFilter(accountName);
                setActiveTab('accounts');
              }}
            />
          )}

          {activeTab === 'ReturnsTab' && (
            <ReturnsTab
              glEntries={glEntries}
              voucherNavigation={voucherNavigation}
              onVoucherNavigationHandled={onVoucherNavigationHandled}
              onOpenGeneralLedger={(partyOrAcc: string, fDate?: string, tDate?: string) => {
                if (partyOrAcc && partyOrAcc !== 'all') {
                  if (allPartyNames.includes(partyOrAcc)) {
                    setGlPartyFilter(partyOrAcc);
                    setGlAccountFilter('all');
                  } else {
                    setGlAccountFilter(partyOrAcc);
                    setGlPartyFilter('all');
                  }
                } else {
                  setGlPartyFilter('all');
                  setGlAccountFilter('all');
                }
                if (fDate !== undefined) setFromDate(fDate);
                if (tDate !== undefined) setToDate(tDate);
                setActiveTab('accounts');
              }}
            />
          )}

          {activeTab === 'approvals' && (
            <ApprovalsTab invoices={invoices} purchases={purchases} onRefresh={() => void loadData()} />
          )}

          {activeTab === 'users_management' && <UserManagementTab />}

          {(activeTab as string) === 'petty_cash' && (
            <UnitOperationsTab
              activeCompany={activeCompany}
              businessUnits={businessUnits}
              activeUnitId={activeUnitId}
              user={user}
              bankAccounts={bankAccountsList}
              voucherNavigation={voucherNavigation}
              onVoucherNavigationHandled={onVoucherNavigationHandled}
                onRefreshGlobal={() => {
                  void fetchLiveNotifications();
                  if (activeCompany?.id) void loadData(activeCompany.id);
                }}
            />
          )}

          {(activeTab as string) === 'capital_loans' && (
            <CapitalLoansTab
              activeCompany={activeCompany}
              onRefreshGlobal={() => { if (activeCompany?.id) void loadData(activeCompany.id); }}
            />
          )}

          {(activeTab as string) === 'bank_accounts' && (
            <BankAccountsTab
              activeCompany={activeCompany}
              businessUnits={businessUnits}
              onDrillDownLedger={(accName: string) => {
                setGlAccountFilter(accName);
                setActiveTab('accounts');
              }}
            />
          )}
        </div>
      </main>

      {/* Customer Modal with Compliance Lock for Sales Users */}
      {showCustomerModal && (() => {
        const isSalesUser = String(user?.role || '').toUpperCase().replace(/\s+/g, '_') === 'SALES_USER';
        const isCustomerCoreLocked = Boolean(editingId && isSalesUser);

        return (
          <div style={{
            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
            background: 'rgba(15, 23, 42, 0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000
          }}>
            <div style={{
              background: '#fff', borderRadius: '12px', width: '100%', maxWidth: '720px', padding: '24px',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1)', maxHeight: '90vh', overflowY: 'auto'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                <h2 style={{ fontSize: '18px', fontWeight: 'bold', margin: 0, color: '#0f172a' }}>
                  {editingId ? (isSalesUser ? 'Update Customer Contact & Address' : 'Edit Customer') : 'New Customer'}
                </h2>
                <button
                  onClick={() => setShowCustomerModal(false)}
                  style={{ background: '#fee2e2', color: '#dc2626', border: 'none', width: '28px', height: '28px', borderRadius: '6px', cursor: 'pointer', fontWeight: 'bold' }}
                >
                  ✕
                </button>
              </div>

              {isCustomerCoreLocked && (
                <div style={{
                  background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e',
                  padding: '8px 12px', borderRadius: '6px', fontSize: '11px', marginBottom: '14px', lineHeight: '1.4'
                }}>
                  <strong>GST Compliance Lock:</strong> Sales Users can only update phone, email, and dispatch address. Legal Name and GSTIN can only be modified by a Manager or Admin.
                </div>
              )}

              <form onSubmit={handleSaveCustomer} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>
                    Customer Name * {isCustomerCoreLocked && <span style={{ color: '#b45309' }}>(Locked)</span>}
                  </label>
                  <input
                    type="text"
                    required
                    disabled={isCustomerCoreLocked}
                    value={customerForm.customer_name}
                    onChange={e => setCustomerForm({ ...customerForm, customer_name: e.target.value })}
                    placeholder="e.g. Acme Corp / John Doe"
                    style={{
                      width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box',
                      background: isCustomerCoreLocked ? '#f1f5f9' : '#fff',
                      color: isCustomerCoreLocked ? '#64748b' : '#0f172a',
                      cursor: isCustomerCoreLocked ? 'not-allowed' : 'text'
                    }}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Customer Type</label>
                    <select
                      disabled={isCustomerCoreLocked}
                      value={customerForm.customer_type}
                      onChange={e => setCustomerForm({ ...customerForm, customer_type: e.target.value as any })}
                      style={{
                        width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box',
                        background: isCustomerCoreLocked ? '#f1f5f9' : '#fff',
                        color: isCustomerCoreLocked ? '#64748b' : '#0f172a',
                        cursor: isCustomerCoreLocked ? 'not-allowed' : 'pointer'
                      }}
                    >
                      <option value="Individual">Individual (B2C / Retail)</option>
                      <option value="Company">Company (B2B)</option>
                    </select>
                  </div>

                  <div>
                    <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Tax / GST Category</label>
                    <select
                      disabled={isCustomerCoreLocked}
                      value={customerForm.gst_category}
                      onChange={e => {
                        const cat = e.target.value;
                        setCustomerForm({
                          ...customerForm,
                          gst_category: cat as any,
                          gstin: cat === 'Unregistered' ? '' : customerForm.gstin
                        });
                      }}
                      style={{
                        width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box',
                        background: isCustomerCoreLocked ? '#f1f5f9' : '#fff',
                        color: isCustomerCoreLocked ? '#64748b' : '#0f172a',
                        cursor: isCustomerCoreLocked ? 'not-allowed' : 'pointer'
                      }}
                    >
                      <option value="Unregistered">Unregistered</option>
                      <option value="Registered Regular">Registered Regular</option>
                      <option value="Registered Composition">Registered Composition</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>
                    Tax ID / GSTIN {isCustomerCoreLocked ? <span style={{ color: '#b45309' }}>(Locked)</span> : <span style={{ fontWeight: 'normal', color: '#94a3b8' }}>(Optional - Leave blank for B2C)</span>}
                  </label>
                  <input
                    type="text"
                    maxLength={15}
                    disabled={isCustomerCoreLocked}
                    value={customerForm.gstin || ''}
                    onChange={e => {
                      const val = e.target.value.toUpperCase();
                      setCustomerForm({
                        ...customerForm,
                        gstin: val,
                        gst_category: val.length > 0 ? 'Registered Regular' : customerForm.gst_category
                      });
                    }}
                    placeholder="e.g. 24AAAAA0000A1Z5"
                    style={{
                      width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box',
                      background: isCustomerCoreLocked ? '#f1f5f9' : '#fff',
                      color: isCustomerCoreLocked ? '#64748b' : '#0f172a',
                      cursor: isCustomerCoreLocked ? 'not-allowed' : 'text'
                    }}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Mobile Number</label>
                    <input
                      type="text"
                      value={customerForm.mobile_no || ''}
                      onChange={e => setCustomerForm({ ...customerForm, mobile_no: e.target.value })}
                      placeholder="e.g. 9876543210"
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                    />
                  </div>

                  <div>
                    <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Email Address</label>
                    <input
                      type="email"
                      value={customerForm.email || ''}
                      onChange={e => setCustomerForm({ ...customerForm, email: e.target.value })}
                      placeholder="client@example.com"
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>City</label>
                    <input
                      type="text"
                      value={customerForm.city || ''}
                      onChange={e => setCustomerForm({ ...customerForm, city: e.target.value })}
                      placeholder="e.g. Ahmedabad / North Bay"
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                    />
                  </div>

                  <div>
                    <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Postal Code / PIN</label>
                    <input
                      type="text"
                      value={customerForm.postal_code || ''}
                      onChange={e => setCustomerForm({ ...customerForm, postal_code: e.target.value })}
                      placeholder="e.g. 380001"
                      style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                    />
                  </div>
                </div>

                <div>
                  <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Address (Street / Building)</label>
                  <textarea
                    rows={2}
                    value={customerForm.address || ''}
                    onChange={e => setCustomerForm({ ...customerForm, address: e.target.value })}
                    placeholder="e.g. Suite 400, Financial District"
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', resize: 'none', boxSizing: 'border-box' }}
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '8px' }}>
                  <button
                    type="button"
                    onClick={() => setShowCustomerModal(false)}
                    style={{ background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1', padding: '8px 16px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    style={{ background: '#0284c7', color: '#fff', border: 'none', padding: '8px 20px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600' }}
                  >
                    {editingId ? 'Update Customer' : 'Save Customer'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* Supplier Modal */}
      {showSupplierModal && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(15, 23, 42, 0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000
        }}>
          <div style={{
            background: '#fff', borderRadius: '12px', width: '100%', maxWidth: '720px', padding: '24px',
            boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1)', maxHeight: '90vh', overflowY: 'auto'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <h2 style={{ fontSize: '18px', fontWeight: 'bold', margin: 0, color: '#0f172a' }}>
                {editingId ? 'Edit Supplier' : 'New Supplier'}
              </h2>
              <button
                onClick={() => setShowSupplierModal(false)}
                style={{ background: '#fee2e2', color: '#dc2626', border: 'none', width: '28px', height: '28px', borderRadius: '6px', cursor: 'pointer', fontWeight: 'bold' }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveSupplier} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Supplier / Vendor Name *</label>
                <input
                  type="text"
                  required
                  value={supplierForm.supplier_name}
                  onChange={e => setSupplierForm({ ...supplierForm, supplier_name: e.target.value })}
                  placeholder="e.g. Apex Industrial Supplies"
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Supplier Type</label>
                  <select
                    value={supplierForm.supplier_type}
                    onChange={e => setSupplierForm({ ...supplierForm, supplier_type: e.target.value as any })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', background: '#fff', boxSizing: 'border-box' }}
                  >
                    <option value="Company">Company (B2B)</option>
                    <option value="Individual">Individual / Proprietor</option>
                  </select>
                </div>

                <div>
                  <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Tax / GST Category</label>
                  <select
                    value={supplierForm.gst_category}
                    onChange={e => {
                      const cat = e.target.value;
                      setSupplierForm({
                        ...supplierForm,
                        gst_category: cat as any,
                        gstin: cat === 'Unregistered' ? '' : supplierForm.gstin
                      });
                    }}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', background: '#fff', boxSizing: 'border-box' }}
                  >
                    <option value="Registered Regular">Registered Regular</option>
                    <option value="Registered Composition">Registered Composition</option>
                    <option value="Unregistered">Unregistered</option>
                  </select>
                </div>
              </div>

              <div>
                <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>
                  Tax ID / GSTIN <span style={{ fontWeight: 'normal', color: '#94a3b8' }}>(Optional - Leave blank if unregistered)</span>
                </label>
                <input
                  type="text"
                  maxLength={15}
                  value={supplierForm.gstin || ''}
                  onChange={e => {
                    const val = e.target.value.toUpperCase();
                    setSupplierForm({
                      ...supplierForm,
                      gstin: val,
                      gst_category: val.length > 0 ? 'Registered Regular' : supplierForm.gst_category
                    });
                  }}
                  placeholder="e.g. 24AAAAA0000A1Z5"
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Mobile Number</label>
                  <input
                    type="text"
                    value={supplierForm.mobile_no || ''}
                    onChange={e => setSupplierForm({ ...supplierForm, mobile_no: e.target.value })}
                    placeholder="e.g. 9876543210"
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                  />
                </div>

                <div>
                  <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Email Address</label>
                  <input
                    type="email"
                    value={supplierForm.email || ''}
                    onChange={e => setSupplierForm({ ...supplierForm, email: e.target.value })}
                    placeholder="vendor@example.com"
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>City</label>
                  <input
                    type="text"
                    value={supplierForm.city || ''}
                    onChange={e => setSupplierForm({ ...supplierForm, city: e.target.value })}
                    placeholder="e.g. Ahmedabad / New York"
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                  />
                </div>

                <div>
                  <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Postal Code / PIN</label>
                  <input
                    type="text"
                    value={supplierForm.postal_code || ''}
                    onChange={e => setSupplierForm({ ...supplierForm, postal_code: e.target.value })}
                    placeholder="e.g. 400001"
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                  />
                </div>
              </div>

              <div>
                <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569' }}>Address (Street / Building)</label>
                <textarea
                  rows={2}
                  value={supplierForm.address || ''}
                  onChange={e => setSupplierForm({ ...supplierForm, address: e.target.value })}
                  placeholder="e.g. 101, Industrial Estate, Ring Road"
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', resize: 'none', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={() => setShowSupplierModal(false)}
                  style={{ background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1', padding: '8px 16px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  style={{ background: '#0284c7', color: '#fff', border: 'none', padding: '8px 20px', borderRadius: '6px', cursor: 'pointer', fontWeight: '600' }}
                >
                  {editingId ? 'Update Supplier' : 'Save Supplier'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Payment Entry Modal */}
      {showPaymentModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }}>
          <div style={{ background: '#fff', borderRadius: '10px', padding: '24px', width: '520px', maxWidth: '94vw', maxHeight: '92vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ margin: 0, fontSize: '18px' }}>{editingId ? 'Edit Payment Entry' : 'Payment Entry'}</h3>
              <button onClick={() => { setShowPaymentModal(false); setEditingId(null); }} style={{ background: '#fee2e2', border: 'none', color: '#ef4444', padding: '4px', borderRadius: '4px', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <form onSubmit={handleSavePayment} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', gap: '10px' }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '12px', fontWeight: '600' }}>Payment Type</label>
                  <select
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}
                    value={paymentForm.payment_type}
                    onChange={e => {
                      const type = e.target.value as 'Receive' | 'Pay';
                      setPaymentForm(prev => ({
                        ...prev,
                        payment_type: type,
                        party_type: type === 'Receive' ? 'Customer' : 'Supplier',
                        party_name: '',
                        reference_no: ''
                      }));
                    }}
                  >
                    <option value="Receive">Receive (From Customer)</option>
                    <option value="Pay">Pay (To Supplier)</option>
                  </select>
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '12px', fontWeight: '600' }}>Mode</label>
                  <select
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}
                    value={paymentForm.mode_of_payment}
                    onChange={e => setPaymentForm({ ...paymentForm, mode_of_payment: e.target.value as any })}
                  >
                    <option value="Bank">Bank Transfer / Wire</option>
                    <option value="Cash">Cash</option>
                    <option value="Cheque">Cheque</option>
                  </select>
                </div>
              </div>

              {(paymentForm.mode_of_payment === 'Bank' || paymentForm.mode_of_payment === 'Cheque') && bankAccountsList.length > 0 && (
                <div>
                  <label style={{ fontSize: '12px', fontWeight: '600', color: '#1d4ed8' }}>Bank Account (Separate Statement Ledger)</label>
                  <select
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #93c5fd', background: '#eff6ff', marginTop: '4px' }}
                    value={(paymentForm as any).bank_account || String(bankAccountsList.find((b: any) => String(b.unit_id || '') === String(activeUnitId))?.id || '')}
                    onChange={e => setPaymentForm({ ...paymentForm, bank_account: e.target.value } as any)}
                  >
                    <option value="">-- Auto-Select Division Bank Account --</option>
                    {bankAccountsList.map((b: any) => (
                      <option key={b.id} value={b.id}>
                        {b.account_name} ({b.purpose_label})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label style={{ fontSize: '12px', fontWeight: '600' }}>Party Name *</label>
                <select
                  required
                  style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}
                  value={paymentForm.party_name}
                  onChange={e => setPaymentForm({ ...paymentForm, party_name: e.target.value })}
                >
                  <option value="">-- Choose Party --</option>
                  {paymentForm.payment_type === 'Receive'
                    ? customers.map(c => <option key={c.id} value={c.customer_name}>{c.customer_name}</option>)
                    : suppliers.map(s => <option key={s.id} value={s.supplier_name}>{s.supplier_name}</option>)}
                </select>
              </div>

              <div>
                <label style={{ fontSize: '12px', fontWeight: '600' }}>Amount ({currencySymbol}) *</label>
                <input
                  type="number"
                  step="0.01"
                  required
                  style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                  value={paymentForm.paid_amount}
                  onChange={e => setPaymentForm({ ...paymentForm, paid_amount: e.target.value })}
                />
              </div>

              <div>
                <label style={{ fontSize: '12px', fontWeight: '600' }}>
                  Against Invoice / Bill <span style={{ fontWeight: 'normal', color: '#64748b' }}>(Leave blank for direct / advance payment)</span>
                </label>
                <select
                  style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', background: '#fff', boxSizing: 'border-box' }}
                  value={paymentForm.reference_no?.startsWith('INV-') || paymentForm.reference_no?.startsWith('PUR-') ? paymentForm.reference_no : ''}
                  onChange={e => {
                    const selRef = e.target.value;
                    let dueAmount = '0';

                    if (paymentForm.payment_type === 'Receive') {
                      const inv = ((modalAllInvoices.length > 0 ? modalAllInvoices : invoices)).find(i => i.invoice_number === selRef);
                      if (inv) {
                        const statusInfo = modalSalesStatusMap[inv.id || 0];
                        dueAmount = (statusInfo ? statusInfo.balance : parseFloat(String(inv.outstanding_amount ?? inv.grand_total))).toFixed(2);
                      }
                    } else {
                      const bill = ((modalAllPurchases.length > 0 ? modalAllPurchases : purchases)).find(p => p.bill_number === selRef);
                      if (bill) {
                        const statusInfo = modalPurchaseStatusMap[bill.id || 0];
                        dueAmount = (statusInfo ? statusInfo.balance : parseFloat(String(bill.outstanding_amount ?? bill.grand_total))).toFixed(2);
                      }
                    }

                    setPaymentForm(prev => ({
                      ...prev,
                      reference_no: selRef,
                      paid_amount: dueAmount !== '0' ? dueAmount : prev.paid_amount,
                      remarks: selRef ? `Payment against ${selRef}` : prev.remarks
                    }));
                  }}
                >
                  <option value="">-- Direct / Advance Payment (No Reference) --</option>
                  {paymentForm.payment_type === 'Receive'
                    ? ((modalAllInvoices.length > 0 ? modalAllInvoices : invoices))
                        .filter(inv => inv.customer_name === paymentForm.party_name && inv.status === 'Approved')
                        .map(inv => {
                          const info = modalSalesStatusMap[inv.id || 0];
                          if (info && info.status === 'Paid') return null;
                          const bal = info ? info.balance : parseFloat(String(inv.grand_total));
                          return (
                            <option key={inv.id} value={inv.invoice_number}>
                              {inv.invoice_number} (Due: {currencySymbol} {bal.toFixed(2)})
                            </option>
                          );
                        })
                    : ((modalAllPurchases.length > 0 ? modalAllPurchases : purchases))
                        .filter(pur => pur.supplier_name === paymentForm.party_name && pur.status === 'Approved')
                        .map(pur => {
                          const info = modalPurchaseStatusMap[pur.id || 0];
                          if (info && info.status === 'Paid') return null;
                          const bal = info ? info.balance : parseFloat(String(pur.grand_total));
                          return (
                            <option key={pur.id} value={pur.bill_number}>
                              {pur.bill_number} (Due: {currencySymbol} {bal.toFixed(2)})
                            </option>
                          );
                        })}
                </select>
              </div>

              <div>
                <label style={{ fontSize: '12px', fontWeight: '600' }}>Reference / UTR / Cheque No (Optional)</label>
                <input
                  placeholder="e.g. WIRE-89472 / CHQ-1002"
                  style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                  value={paymentForm.reference_no?.startsWith('INV-') || paymentForm.reference_no?.startsWith('PUR-') ? '' : paymentForm.reference_no}
                  onChange={e => setPaymentForm({ ...paymentForm, reference_no: e.target.value })}
                />
              </div>

              <div>
                <label style={{ fontSize: '12px', fontWeight: '600' }}>Remarks / Narration</label>
                <input
                  placeholder="e.g. Settlement for INV-0001"
                  style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                  value={paymentForm.remarks || ''}
                  onChange={e => setPaymentForm({ ...paymentForm, remarks: e.target.value })}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
                <button type="button" onClick={() => { setShowPaymentModal(false); setEditingId(null); }} style={{ padding: '8px 14px', borderRadius: '6px', border: 'none', background: '#ef4444', color: '#fff', cursor: 'pointer', fontWeight: '600' }}>Cancel</button>
                <button type="submit" style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', cursor: 'pointer', fontWeight: '600' }}>
                  {editingId ? 'Update Payment' : 'Save Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Item Modal */}
      {showItemModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }}>
          <div style={{ background: '#fff', borderRadius: '12px', padding: '24px', width: '94vw', maxWidth: '760px', maxHeight: '90vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <h3 style={{ margin: 0, fontSize: '18px' }}>{editingId ? 'Edit Item' : 'Create New Item'}</h3>
              <button onClick={() => setShowItemModal(false)} style={{ background: '#fee2e2', border: 'none', color: '#ef4444', padding: '4px', borderRadius: '4px', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <form onSubmit={handleSaveItem} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', gap: '10px' }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '12px', fontWeight: '600' }}>Item Code *</label>
                  <input required placeholder="e.g. CHM-001" style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} value={itemForm.item_code} onChange={e => setItemForm({ ...itemForm, item_code: e.target.value })} />
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '12px', fontWeight: '600' }}>Category</label>
                  <select style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box', background: '#fff' }} value={itemForm.category} onChange={e => {
                    const cat = e.target.value;
                    const sug = suggestHsnFromNameOrCategory(itemForm.item_name, cat);
                    const autoCode = !editingId ? getNextItemCode(items, cat) : itemForm.item_code;
                    setItemForm({
                      ...itemForm,
                      item_code: autoCode,
                      category: cat,
                      ...(cat === 'Free / Utility' && !editingId ? { standard_rate: '0', selling_rate: '0', current_stock: '0' } : {}),
                      hsn_code: (!(itemForm as any).hsn_code && sug) ? sug.hsn : ((itemForm as any).hsn_code || ''),
                      gst_rate: sug ? sug.gst : ((itemForm as any).gst_rate || '18'),
                    } as any);
                  }}>
                    <option value="General">General</option>
                    <option value="Raw Material">Raw Material</option>
                    <option value="Finished Goods">Finished Goods</option>
                    <option value="Chemicals">Chemicals</option>
                    <option value="Textiles">Textiles</option>
                    <option value="Hardware">Hardware</option>
                    <option value="Packaging">Packaging</option>
                    <option value="Free / Utility">Free / Utility (Unlimited / Zero-Cost)</option>
                  </select>
                </div>
              </div>
              <div>
                <label style={{ fontSize: '12px', fontWeight: '600' }}>Item Name *</label>
                <input
                  required
                  placeholder="e.g. Industrial Base Resin"
                  style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                  value={itemForm.item_name}
                  onChange={e => {
                    const nm = e.target.value;
                    const sug = suggestHsnFromNameOrCategory(nm, itemForm.category);
                    setItemForm({
                      ...itemForm,
                      item_name: nm,
                      hsn_code: (!editingId && sug) ? sug.hsn : ((itemForm as any).hsn_code || ''),
                      gst_rate: (!editingId && sug) ? sug.gst : ((itemForm as any).gst_rate || '18'),
                    } as any);
                  }}
                />
              </div>
              <div style={{ display: 'flex', gap: '10px' }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '12px', fontWeight: '600' }}>Unit (UOM) *</label>
                  <select
                    required
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box', background: '#fff', cursor: 'pointer' }}
                    value={itemForm.unit || 'Nos'}
                    onChange={e => setItemForm({ ...itemForm, unit: e.target.value })}
                  >
                    <option value="Nos">Nos (Numbers)</option>
                    <option value="Ltr">Ltr (Litre)</option>
                    <option value="Mtr">Mtr (Meter)</option>
                    <option value="Kg">Kg (Kilogram)</option>
                    <option value="Box">Box</option>
                    <option value="Pcs">Pcs (Pieces)</option>
                    <option value="Ton">Ton</option>
                    <option value="Roll">Roll</option>
                    <option value="Sqft">Sqft</option>
                    <option value="Bottle">Bottle</option>
                    <option value="Gram">Gram</option>
                    <option value="ML">ML (Millilitre)</option>
                    <option value="Set">Set</option>
                    <option value="Pair">Pair</option>
                  </select>
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label style={{ fontSize: '12px', fontWeight: '600' }}>HSN / SAC Code</label>
                    <button
                      type="button"
                      onClick={() => {
                        const sug = suggestHsnFromNameOrCategory(itemForm.item_name, itemForm.category);
                        if (sug) {
                          setItemForm({ ...itemForm, hsn_code: sug.hsn, gst_rate: sug.gst } as any);
                        }
                      }}
                      style={{ border: 'none', background: '#e0f2fe', color: '#0369a1', fontSize: '10px', fontWeight: 700, padding: '2px 6px', borderRadius: '4px', cursor: 'pointer' }}
                    >
                      Auto Get
                    </button>
                  </div>
                  <input
                    list="hsn-suggestions"
                    placeholder="Auto-fills from item name"
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                    value={(itemForm as any).hsn_code ?? ''}
                    onChange={e => {
                      const val = e.target.value;
                      const found = COMMON_HSN_LIST.find(x => x.hsn === val.trim());
                      setItemForm({
                        ...itemForm,
                        hsn_code: val,
                        gst_rate: found ? found.gst : ((itemForm as any).gst_rate || '18'),
                      } as any);
                    }}
                  />
                  <datalist id="hsn-suggestions">
                    {COMMON_HSN_LIST.map((x) => (
                      <option key={x.hsn} value={x.hsn}>{x.label} ({x.gst}% GST)</option>
                    ))}
                  </datalist>
                </div>
                <div style={{ width: '95px' }}>
                  <label style={{ fontSize: '12px', fontWeight: '600' }}>GST %</label>
                  <select
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box', background: '#fff' }}
                    value={(itemForm as any).gst_rate ?? '18'}
                    onChange={e => setItemForm({ ...itemForm, gst_rate: e.target.value } as any)}
                  >
                    <option value="0">0%</option>
                    <option value="5">5%</option>
                    <option value="12">12%</option>
                    <option value="18">18%</option>
                    <option value="28">28%</option>
                  </select>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '10px', background: '#f8fafc', padding: '8px 10px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: '11px', fontWeight: '600', color: '#475569' }}>Alternate Unit (Optional)</label>
                  <select
                    style={{ width: '100%', padding: '7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', boxSizing: 'border-box', background: '#fff', fontSize: '12px' }}
                    value={(itemForm as any).alt_unit || ''}
                    onChange={e => setItemForm({ ...itemForm, alt_unit: e.target.value } as any)}
                  >
                    <option value="">None (Single Unit)</option>
                    <option value="Nos">Nos (Numbers)</option>
                    <option value="Pcs">Pcs (Pieces)</option>
                    <option value="Box">Box</option>
                    <option value="Mtr">Mtr (Meter)</option>
                    <option value="Kg">Kg (Kilogram)</option>
                    <option value="Ltr">Ltr (Litre)</option>
                    <option value="Roll">Roll</option>
                    <option value="Set">Set</option>
                    <option value="Pair">Pair</option>
                  </select>
                </div>
                <div style={{ flex: 1.2 }}>
                  <label style={{ fontSize: '11px', fontWeight: '600', color: '#475569' }}>
                    1 {itemForm.unit || 'Unit'} = ? {(itemForm as any).alt_unit || 'Alt Unit'}
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0.0001"
                    disabled={!(itemForm as any).alt_unit}
                    placeholder="e.g. 3, 4, 5..."
                    style={{ width: '100%', padding: '7px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '3px', boxSizing: 'border-box', fontSize: '12px', background: !(itemForm as any).alt_unit ? '#f1f5f9' : '#fff' }}
                    value={(itemForm as any).conversion_factor ?? '1'}
                    onChange={e => setItemForm({ ...itemForm, conversion_factor: e.target.value } as any)}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', gap: '10px' }}>
                <div style={{ flex: 1 }}><label style={{ fontSize: '12px', fontWeight: '600' }}>Purchase / Cost Rate ({currencySymbol})</label><input type="number" step="0.01" style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} value={itemForm.standard_rate} onChange={e => setItemForm({ ...itemForm, standard_rate: e.target.value })} /></div>
                <div style={{ flex: 1 }}><label style={{ fontSize: '12px', fontWeight: '600' }}>Selling Rate ({currencySymbol})</label><input type="number" step="0.01" style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }} value={(itemForm as any).selling_rate ?? ''} onChange={e => setItemForm({ ...itemForm, selling_rate: e.target.value } as any)} /></div>
                <div style={{ width: '95px' }}><label style={{ fontSize: '12px', fontWeight: '600' }}>Stock</label><input type="number" readOnly disabled style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box', background: '#f1f5f9', color: '#64748b' }} value={itemForm.current_stock} /></div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
                <button type="button" onClick={() => setShowItemModal(false)} style={{ padding: '8px 14px', borderRadius: '6px', border: 'none', background: '#ef4444', color: '#fff', cursor: 'pointer', fontWeight: '600' }}>Cancel</button>
                <button type="submit" style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', cursor: 'pointer', fontWeight: '600' }}>{editingId ? 'Update Item' : 'Save Item'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Sales Invoice Modal */}
      {showInvoiceModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }}>
          <div style={{ background: '#fff', borderRadius: '10px', padding: '24px', width: '1080px', maxWidth: '96vw', maxHeight: '92vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <h3 style={{ margin: 0, fontSize: '18px' }}>{editingId ? 'Edit Sales Invoice' : 'Create Sales Invoice'}</h3>
              <button onClick={() => setShowInvoiceModal(false)} style={{ background: '#fee2e2', border: 'none', color: '#ef4444', padding: '4px', borderRadius: '4px', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <form onSubmit={handleSaveInvoice} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', gap: '10px', background: ((invoiceForm as any).invoice_type === 'JOB_WORK') ? '#fef3c7' : '#f8fafc', padding: '10px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                <div style={{ flex: 1.4 }}>
                  <label style={{ fontSize: '12px', fontWeight: '700', color: '#334155' }}>Invoice Type</label>
                  <select
                    style={fieldStyle}
                    value={(invoiceForm as any).invoice_type || 'SALES'}
                    onChange={e => {
                      const val = e.target.value;
                      const updatedLines = invoiceForm.lines.map((ln: any) => ({
                        ...ln,
                        hsn_code: val === 'JOB_WORK' ? (ln.hsn_code || '9988') : ''
                      }));
                      setInvoiceForm({ ...invoiceForm, invoice_type: val, lines: updatedLines } as any);
                    }}
                  >
                    <option value="SALES">Regular Sales Invoice (Goods — Deducts Stock &amp; COGS)</option>
                    <option value="JOB_WORK">Job Work Invoice (Labour Charges — SAC 9988, No Stock Deduction)</option>
                  </select>
                </div>
                {((invoiceForm as any).invoice_type === 'JOB_WORK') && (
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '12px', fontWeight: '700', color: '#92400e' }}>Party Challan / Job Ref #</label>
                    <input
                      placeholder="e.g. CH-101 / MFG-0005"
                      style={fieldStyle}
                      value={(invoiceForm as any).party_challan_no || ''}
                      onChange={e => setInvoiceForm({ ...invoiceForm, party_challan_no: e.target.value } as any)}
                    />
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', gap: '10px' }}>
                <div style={{ flex: 1 }}><label style={{ fontSize: '12px', fontWeight: '600' }}>Invoice #</label><input required disabled={!!editingId} style={{ ...fieldStyle, background: editingId ? '#f1f5f9' : '#fff' }} value={invoiceForm.invoice_number} onChange={e => setInvoiceForm({ ...invoiceForm, invoice_number: e.target.value })} /></div>
                <div style={{ flex: 1 }}><label style={{ fontSize: '12px', fontWeight: '600' }}>Date</label><input type="date" required style={fieldStyle} value={invoiceForm.posting_date} onChange={e => setInvoiceForm({ ...invoiceForm, posting_date: e.target.value })} /></div>
                <div style={{ flex: 1 }}><label style={{ fontSize: '12px', fontWeight: '600' }}>Due Date</label><input type="date" required style={fieldStyle} value={invoiceForm.due_date} onChange={e => setInvoiceForm({ ...invoiceForm, due_date: e.target.value })} /></div>
                <div style={{ width: '110px' }}><label style={{ fontSize: '12px', fontWeight: '600' }}>Tax / GST %</label><select style={fieldStyle} value={invoiceForm.tax_rate} onChange={e => setInvoiceForm({ ...invoiceForm, tax_rate: e.target.value })}>{GST_SLABS.map(s => (<option key={s} value={s}>{s}%</option>))}</select></div>
              </div>
              <div><label style={{ fontSize: '12px', fontWeight: '600' }}>Customer</label><select required style={fieldStyle} value={invoiceForm.customer_id} onChange={e => setInvoiceForm({ ...invoiceForm, customer_id: e.target.value })}><option value="">-- Choose Customer --</option>{customers.map(c => (<option key={c.id} value={c.id}>{c.customer_name}</option>))}</select></div>

              <div>
                <label style={{ fontSize: '12px', fontWeight: '600', display: 'block', marginBottom: '6px' }}>Line Items</label>
                <LineItemsEditor
                  lines={invoiceForm.lines}
                  items={items}
                  showStock={true}
                  currencySymbol={currencySymbol}
                  onChange={lines => setInvoiceForm(prev => ({ ...prev, lines }))}
                />
              </div>

              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span>Net Total</span><strong>{currencySymbol} {invoiceNet.toFixed(2)}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span>Tax ({invoiceForm.tax_rate}%)</span><strong>{currencySymbol} {invoiceTax.toFixed(2)}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '6px' }}>
                <span style={{ fontSize: '13px' }}>Adjustment (+/-) <span style={{ fontSize: '11px', color: '#64748b' }}>(Freight / Round-off)</span></span>
                <input
                  type="number"
                  step="0.01"
                  placeholder="0.00"
                  style={{ ...fieldStyle, width: '130px', textAlign: 'right', padding: '5px 8px' }}
                  value={(invoiceForm as any).adjustment ?? ''}
                  onChange={e => setInvoiceForm({ ...invoiceForm, adjustment: e.target.value } as any)}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid #e2e8f0', paddingTop: '6px', marginTop: '6px', fontSize: '15px' }}>
                <strong>Grand Total</strong><strong style={{ color: '#0369a1' }}>{currencySymbol} {(invoiceNet + invoiceTax + invoiceAdj).toFixed(2)}</strong>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
                <button type="button" onClick={() => setShowInvoiceModal(false)} style={{ padding: '8px 14px', borderRadius: '6px', border: 'none', background: '#ef4444', color: '#fff', cursor: 'pointer', fontWeight: '600' }}>Cancel</button>
                <button type="submit" style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', cursor: 'pointer', fontWeight: '600' }}>{editingId ? 'Update Invoice' : 'Submit Invoice'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Purchase Bill Modal */}
      {showPurchaseModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 }}>
          <div style={{ background: '#fff', borderRadius: '10px', padding: '24px', width: '1080px', maxWidth: '96vw', maxHeight: '92vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <h3 style={{ margin: 0, fontSize: '18px' }}>{editingId ? 'Edit Purchase Bill' : 'Record Purchase Bill'}</h3>
              <button onClick={() => setShowPurchaseModal(false)} style={{ background: '#fee2e2', border: 'none', color: '#ef4444', padding: '4px', borderRadius: '4px', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <form onSubmit={handleSavePurchase} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', gap: '10px' }}>
                <div style={{ flex: 1 }}><label style={{ fontSize: '12px', fontWeight: '600' }}>Bill #</label><input required disabled={!!editingId} style={{ ...fieldStyle, background: editingId ? '#f1f5f9' : '#fff' }} value={purchaseForm.bill_number} onChange={e => setPurchaseForm({ ...purchaseForm, bill_number: e.target.value })} /></div>
                <div style={{ flex: 1 }}><label style={{ fontSize: '12px', fontWeight: '600' }}>Posting Date</label><input type="date" required style={fieldStyle} value={purchaseForm.posting_date} onChange={e => setPurchaseForm({ ...purchaseForm, posting_date: e.target.value })} /></div>
                <div style={{ flex: 1 }}><label style={{ fontSize: '12px', fontWeight: '600' }}>Due Date</label><input type="date" required style={fieldStyle} value={purchaseForm.due_date} onChange={e => setPurchaseForm({ ...purchaseForm, due_date: e.target.value })} /></div>
                <div style={{ width: '110px' }}><label style={{ fontSize: '12px', fontWeight: '600' }}>Tax / GST %</label><select style={fieldStyle} value={purchaseForm.tax_rate} onChange={e => setPurchaseForm({ ...purchaseForm, tax_rate: e.target.value })}>{GST_SLABS.map(s => (<option key={s} value={s}>{s}%</option>))}</select></div>
              </div>
              <div><label style={{ fontSize: '12px', fontWeight: '600' }}>Select Supplier *</label><select required style={fieldStyle} value={purchaseForm.supplier_id} onChange={e => setPurchaseForm({ ...purchaseForm, supplier_id: e.target.value })}><option value="">-- Choose Supplier --</option>{suppliers.map(s => (<option key={s.id} value={s.id}>{s.supplier_name}</option>))}</select></div>

              <div>
                <label style={{ fontSize: '12px', fontWeight: '600', display: 'block', marginBottom: '6px' }}>Line Items</label>
                <LineItemsEditor
                  priceMode="buying"
                  lines={purchaseForm.lines}
                  items={items}
                  showStock={false}
                  currencySymbol={currencySymbol}
                  onChange={lines => setPurchaseForm(prev => ({ ...prev, lines }))}
                />
              </div>

              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span>Net Total</span><strong>{currencySymbol} {purchaseNet.toFixed(2)}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span>Input Tax ({purchaseForm.tax_rate}%)</span><strong>{currencySymbol} {purchaseTax.toFixed(2)}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid #e2e8f0', paddingTop: '6px', fontSize: '15px' }}>
                  <strong>Total Payable</strong><strong style={{ color: '#0369a1' }}>{currencySymbol} {(purchaseNet + purchaseTax).toFixed(2)}</strong>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
                <button type="button" onClick={() => setShowPurchaseModal(false)} style={{ padding: '8px 14px', borderRadius: '6px', border: 'none', background: '#ef4444', color: '#fff', cursor: 'pointer', fontWeight: '600' }}>Cancel</button>
                <button type="submit" style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', cursor: 'pointer', fontWeight: '600' }}>{editingId ? 'Update Bill' : 'Submit Bill'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {selectedInvoiceForPrint && (
        <InvoicePrintModal
          invoice={selectedInvoiceForPrint}
          customer={customers.find(c => c.id === selectedInvoiceForPrint.customer || c.customer_name === selectedInvoiceForPrint.customer_name)}
          itemsMaster={items}
          company={activeCompany}
          onClose={() => setSelectedInvoiceForPrint(null)}
        />
      )}

      {selectedPurchaseForPrint && (
        <PurchaseBillPrintModal
          bill={selectedPurchaseForPrint}
          supplier={suppliers.find(s => s.id === selectedPurchaseForPrint.supplier || s.supplier_name === selectedPurchaseForPrint.supplier_name)}
          itemsMaster={items}
          company={activeCompany} 
          onClose={() => setSelectedPurchaseForPrint(null)}
        />
      )}

      {selectedPaymentForPrint && (
        <PaymentPrintModal
          payment={selectedPaymentForPrint}
          company={activeCompany}
          onClose={() => setSelectedPaymentForPrint(null)}
        />
      )}

      {showLedgerPrintModal && (
        <LedgerPrintModal
          entries={ledgerPrintPayload?.entries || glEntries}
          accountFilter={glAccountFilter}
          partyFilter={glPartyFilter}
          totalDebit={ledgerPrintPayload?.totals?.debit ?? totalDebit}
          totalCredit={ledgerPrintPayload?.totals?.credit ?? totalCredit}
          closingBalance={ledgerPrintPayload?.totals?.closing ?? closingBalance}
          company={activeCompany}
          invoices={invoices}
          purchases={purchases}
          statementGroups={ledgerPrintPayload?.groups}
          statementTotals={ledgerPrintPayload?.totals}
          periodLabel={ledgerPrintPayload?.periodLabel}
          onClose={() => {
            setShowLedgerPrintModal(false);
            setLedgerPrintPayload(null);
          }}
        />
      )}

      <JournalEntryModal
        isOpen={showJournalModal}
        onClose={() => setShowJournalModal(false)}
        onSave={handleSaveJournalEntry}
        allPartyNames={allPartyNames}
      />

      <PaymentReconciliationModal
        isOpen={showReconciliationModal}
        onClose={() => setShowReconciliationModal(false)}
        customers={customers}
        suppliers={suppliers}
        onReconciliationDone={() => void loadData()}
      />

      {showFinancePrintModal && finance && (
        <FinancialReportPrintModal 
          finance={finance}
          company={activeCompany} 
          companyName={activeCompany?.name}
          onClose={() => setShowFinancePrintModal(false)} 
        />
      )}

      {showGstModal && (
        <GSTPrintModal 
          data={gstData} 
          companyName={activeCompany?.name || 'TallyBIZ Enterprise'}
          onClose={() => setShowGstModal(false)} 
        />
      )}
      <UserProfileModal isOpen={isProfileOpen} onClose={() => setIsProfileOpen(false)} />

      {/* Tally Style Quit Confirmation Popup */}
      <QuitConfirmModal
        isOpen={showQuitModal}
        onConfirm={() => {
          setShowQuitModal(false);
          handleCleanLogout();
        }}
        onCancel={() => setShowQuitModal(false)}
      />

      {showAddUnitModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1300 }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '400px', maxWidth: '94vw', padding: '22px' }}>
            <h3 style={{ margin: '0 0 12px 0', fontSize: '17px' }}>Add New Factory / Business Unit</h3>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!activeCompany?.id || !newUnitName.trim()) return;
                const res = await fetch(`${API_BASE}/accounts/units/?company_id=${activeCompany.id}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ name: newUnitName.trim(), unit_type: newUnitType }),
                });
                if (res.ok) {
                  const created = await res.json();
                  const uRes = await fetch(`${API_BASE}/accounts/units/?company_id=${activeCompany.id}`);
                  if (uRes.ok) setBusinessUnits(await uRes.json());
                  setShowAddUnitModal(false);
                  if (created?.id) {
                    localStorage.setItem('active_unit_id', String(created.id));
                    setActiveUnitId(String(created.id));
                    if (newUnitType === 'MANUFACTURING') setActiveTab('production');
                  }
                }
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
            >
              <div>
                <label style={{ fontSize: '12px', fontWeight: 600 }}>Unit Type *</label>
                <select value={newUnitType} onChange={(e) => setNewUnitType(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px' }}>
                  <option value="MANUFACTURING">Manufacturing Unit (Factory Plant)</option>
                  <option value="TRADING">Trading / Sales Branch</option>
                  <option value="CUSTOM">Custom Warehouse / Branch</option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: '12px', fontWeight: 600 }}>Unit Name *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Manufacturing Unit 2 (Naroda Plant)"
                  value={newUnitName}
                  onChange={(e) => setNewUnitName(e.target.value)}
                  style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', marginTop: '4px', boxSizing: 'border-box' }}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button type="button" onClick={() => setShowAddUnitModal(false)} style={{ padding: '8px 14px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#fff' }}>Cancel</button>
                <button type="submit" style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', background: '#0284c7', color: '#fff', fontWeight: 600 }}>Create Unit</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <MainERPApp />
    </AuthProvider>
  );
}
