import { AppVersionBanner } from './AppVersionBanner';
import React, { useState, useEffect, useMemo } from 'react';
import {
  ShoppingCart,
  ShoppingBag,
  Users,
  Truck,
  Package,
  BookOpen,
  CreditCard,
  PieChart,
  Layers,
  Factory,
  CheckCircle,
  Wallet,
  Landmark,
  Building2,
  ArrowRight,
  CornerUpLeft,
} from 'lucide-react';

interface ModuleHubProps {
  onSelectModule: (tab: any) => void;
  onBackToCompanies: () => void;
  user: any;
  activeCompany: any;
  pendingApprovalsCount: number;
  activeUnitType?: string;
}

interface HubItem {
  key: string;
  label: string;
  subtitle: string;
  group: string;
  accent: string;
  badge?: number;
  icon: React.ReactNode;
}

export const ModuleHub: React.FC<ModuleHubProps> = ({
  onSelectModule,
  onBackToCompanies,
  user,
  activeCompany,
  pendingApprovalsCount,
  activeUnitType = 'ALL',
}) => {
  const roleUpper = String(user?.role || '').trim().toUpperCase().replace(/\s+/g, '_');
  const isCA = roleUpper === 'CA' || roleUpper.includes('HEADOFFICE');
  const isAdmin =
    (roleUpper === 'ADMIN' || roleUpper === 'OWNER' || roleUpper === 'SUPERADMIN' || Boolean(user?.is_superuser)) &&
    !isCA;
  const isExec = ['CEO', 'GM', 'MANAGER'].includes(roleUpper);
  const isAccounts = roleUpper === 'ACCOUNTS';
  const isFactoryRole = roleUpper === 'FACTORY';
  const isSalesPurRole = roleUpper === 'SALES_USER' || roleUpper === 'SALES_PURCHASE' || roleUpper === 'STAFF';

  const rawPerms = user?.custom_permissions;
  const allowedPerms: string[] = Array.isArray(rawPerms)
    ? rawPerms
    : Array.isArray(rawPerms?.allowed)
    ? rawPerms.allowed
    : [];
  const revokedPerms: string[] = Array.isArray(rawPerms?.revoked) ? rawPerms.revoked : [];

  const canAccess = (modKey: string) => {
    if (isAdmin) return true;
    if (revokedPerms.includes(modKey)) return false;
    if (allowedPerms.includes(modKey)) return true;

    if (modKey === 'users_management') return false;
    if (modKey === 'capital_loans') return isCA;
    if (isCA) return true;
    if (isExec) return !['capital_loans', 'users_management'].includes(modKey);
    if (isAccounts)
      return [
        'approvals',
        'payments',
        'bank_accounts',
        'accounts',
        'reports',
        'gst',
        'petty_cash',
        'suppliers',
        'customers',
      ].includes(modKey);
    if (isFactoryRole) return ['production', 'stock', 'stock_ledger', 'petty_cash'].includes(modKey);
    if (isSalesPurRole)
      return ['selling', 'buying', 'customers', 'suppliers', 'returns', 'stock', 'stock_ledger', 'petty_cash'].includes(
        modKey
      );
    return false;
  };

  const unitMode = String(activeUnitType || 'ALL').toUpperCase();
  const isAll = unitMode === 'ALL';
  const isHO = unitMode === 'HO';
  const isTrading = unitMode === 'TRADING';
  const isMfg = unitMode === 'MANUFACTURING';

  const showCommercial =
    (isTrading || isHO || isAll) &&
    !isFactoryRole &&
    (canAccess('selling') ||
      canAccess('buying') ||
      canAccess('customers') ||
      canAccess('suppliers') ||
      canAccess('returns') ||
      canAccess('stock'));

  const showFactory =
    (isMfg || isHO || isAll) &&
    !isSalesPurRole &&
    !isAccounts &&
    (canAccess('production') || canAccess('stock') || canAccess('stock_ledger'));

  const showAccounts =
    (isHO || isAll) &&
    !isSalesPurRole &&
    !isFactoryRole &&
    (canAccess('payments') || canAccess('bank_accounts') || canAccess('capital_loans') || canAccess('accounts'));

  const showGovernance = (isHO || isAll) && (canAccess('reports') || canAccess('gst') || isAdmin);

  const items = useMemo<HubItem[]>(() => {
    const list: HubItem[] = [];

    if ((isHO || isAll) && canAccess('approvals')) {
      list.push({
        key: 'approvals',
        label: 'Approvals & Query Hub',
        subtitle: 'Pending voucher approvals & internal queries',
        group: 'PRIORITY & COUNTER DESK',
        accent: '#f59e0b',
        badge: pendingApprovalsCount > 0 ? pendingApprovalsCount : undefined,
        icon: <CheckCircle size={20} />,
      });
    }
    if (canAccess('petty_cash')) {
      list.push({
        key: 'petty_cash',
        label: isAccounts || isHO ? 'Dept Requests & Cash Desk' : 'Requests & Counter Cash',
        subtitle: 'Unit expenses, salary payouts & petty cash',
        group: 'PRIORITY & COUNTER DESK',
        accent: '#8b5cf6',
        icon: <Wallet size={20} />,
      });
    }

    if (showCommercial) {
      if (canAccess('selling')) {
        list.push({
          key: 'selling',
          label: 'Selling (Challan & Invoice)',
          subtitle: 'Sales orders, proforma, dispatch & GST invoices',
          group: '1. SALES & PURCHASE',
          accent: '#0284c7',
          icon: <ShoppingCart size={20} />,
        });
      }
      if (canAccess('buying')) {
        list.push({
          key: 'buying',
          label: 'Buying (Bills & Requests)',
          subtitle: 'Purchase orders, supplier bills & inward stock',
          group: '1. SALES & PURCHASE',
          accent: '#0ea5e9',
          icon: <ShoppingBag size={20} />,
        });
      }
      if (canAccess('customers')) {
        list.push({
          key: 'customers',
          label: 'Customers',
          subtitle: 'Customer directory, GSTIN & receivable ledgers',
          group: '1. SALES & PURCHASE',
          accent: '#2563eb',
          icon: <Users size={20} />,
        });
      }
      if (canAccess('suppliers')) {
        list.push({
          key: 'suppliers',
          label: 'Suppliers',
          subtitle: 'Vendor master, payable balances & terms',
          group: '1. SALES & PURCHASE',
          accent: '#4f46e5',
          icon: <Truck size={20} />,
        });
      }
      if (canAccess('returns')) {
        list.push({
          key: 'ReturnsTab',
          label: 'Credit & Debit Notes',
          subtitle: 'Sales returns, purchase returns & adjustments',
          group: '1. SALES & PURCHASE',
          accent: '#ec4899',
          icon: <CreditCard size={20} />,
        });
      }
      if (canAccess('stock')) {
        list.push({
          key: 'stock',
          label: 'Stock (Items)',
          subtitle: 'Item master, HSN codes, rates & live stock',
          group: '1. SALES & PURCHASE',
          accent: '#0891b2',
          icon: <Package size={20} />,
        });
      }
      if (canAccess('stock_ledger')) {
        list.push({
          key: 'stock-ledger',
          label: 'Stock Movement Ledger',
          subtitle: 'Item-wise inward, outward & batch register',
          group: '1. SALES & PURCHASE',
          accent: '#0d9488',
          icon: <Layers size={20} />,
        });
      }
    }

    if (showFactory) {
      if (canAccess('production')) {
        list.push({
          key: 'production',
          label: 'Production, BOM & Challan',
          subtitle: 'Manufacturing batches, BOM & dispatch challans',
          group: '2. FACTORY & PRODUCTION',
          accent: '#10b981',
          icon: <Factory size={20} />,
        });
      }
      if (!showCommercial && canAccess('stock')) {
        list.push({
          key: 'stock',
          label: 'Factory Stock & Dispatch',
          subtitle: 'Raw material & finished goods inventory',
          group: '2. FACTORY & PRODUCTION',
          accent: '#059669',
          icon: <Package size={20} />,
        });
      }
      if (!showCommercial && canAccess('stock_ledger')) {
        list.push({
          key: 'stock-ledger',
          label: 'Factory Stock Ledger',
          subtitle: 'Production consumption & dispatch register',
          group: '2. FACTORY & PRODUCTION',
          accent: '#0d9488',
          icon: <Layers size={20} />,
        });
      }
    }

    if (showAccounts) {
      if (canAccess('payments')) {
        list.push({
          key: 'payments',
          label: 'Payments & Payouts',
          subtitle: 'Receipts, vendor payments & contra vouchers',
          group: '3. ACCOUNTS & BANKING',
          accent: '#16a34a',
          icon: <CreditCard size={20} />,
        });
      }
      if (canAccess('bank_accounts')) {
        list.push({
          key: 'bank_accounts',
          label: 'Bank Accounts & Loans',
          subtitle: 'Bank book, reconciliation & loan schedules',
          group: '3. ACCOUNTS & BANKING',
          accent: '#0284c7',
          icon: <Building2 size={20} />,
        });
      }
      if (canAccess('capital_loans')) {
        list.push({
          key: 'capital_loans',
          label: 'Partners Capital & Assets',
          subtitle: 'Capital accounts, fixed assets & depreciation',
          group: '3. ACCOUNTS & BANKING',
          accent: '#7c3aed',
          icon: <Landmark size={20} />,
        });
      }
      if (canAccess('accounts')) {
        list.push({
          key: 'accounts',
          label: 'General Ledger',
          subtitle: 'Chart of accounts, journal entries & day book',
          group: '3. ACCOUNTS & BANKING',
          accent: '#334155',
          icon: <BookOpen size={20} />,
        });
      }
    }

    if (showGovernance) {
      if (canAccess('reports')) {
        list.push({
          key: 'reports',
          label: 'Profit & Loss / Balance Sheet',
          subtitle: 'Trial balance, P&L statement & financial health',
          group: '4. REPORTS & GOVERNANCE',
          accent: '#2563eb',
          icon: <PieChart size={20} />,
        });
      }
      if (canAccess('gst')) {
        list.push({
          key: 'gst',
          label: 'GST Returns (GSTR-1/3B)',
          subtitle: 'Tax summary, B2B/B2C returns & ITC reconciliation',
          group: '4. REPORTS & GOVERNANCE',
          accent: '#d97706',
          icon: <PieChart size={20} />,
        });
      }
      if (isAdmin) {
        list.push({
          key: 'users_management',
          label: 'Users & Approval Matrix',
          subtitle: 'Staff roles, permissions & multi-unit access',
          group: '4. REPORTS & GOVERNANCE',
          accent: '#dc2626',
          icon: <Users size={20} />,
        });
      }
    }

    return list;
  }, [
    isHO,
    isAll,
    showCommercial,
    showFactory,
    showAccounts,
    showGovernance,
    isAdmin,
    isAccounts,
    pendingApprovalsCount,
    roleUpper,
    user,
  ]);

  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    setSelectedIndex((prev) => (prev >= items.length ? 0 : prev));
  }, [items.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
      ) {
        return;
      }
      if (items.length === 0) return;

      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % items.length);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + items.length) % items.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const chosen = items[selectedIndex];
        if (chosen) onSelectModule(chosen.key);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, selectedIndex, onSelectModule]);

  const groups = useMemo(() => {
    const map = new Map<string, { item: HubItem; flatIndex: number }[]>();
    items.forEach((item, idx) => {
      const arr = map.get(item.group) || [];
      arr.push({ item, flatIndex: idx });
      map.set(item.group, arr);
    });
    return Array.from(map.entries());
  }, [items]);

  const deskLabel =
    isFactoryRole || isMfg
      ? 'FACTORY / PRODUCTION DESK'
      : isSalesPurRole || isTrading
      ? 'SALES & PURCHASE DESK'
      : isAccounts
      ? 'ACCOUNTS & TREASURY DESK'
      : isExec
      ? `${roleUpper} EXECUTIVE DESK`
      : isCA
      ? 'CA / AUDIT HEADOFFICE'
      : 'CONSOLIDATED OWNER VIEW';

  return (
    <div style={{ maxWidth: '1340px', margin: '0 auto', padding: '20px 24px 36px 24px' }}>
      <AppVersionBanner compact />

      {/* Gateway Header Banner */}
      <div
        style={{
          background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
          color: '#f8fafc',
          borderRadius: '12px',
          padding: '18px 24px',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '14px',
          marginBottom: '22px',
          boxShadow: '0 6px 18px rgba(15, 23, 42, 0.14)',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <span
              style={{
                background: '#0284c7',
                color: '#ffffff',
                fontSize: '11px',
                fontWeight: 800,
                padding: '3px 9px',
                borderRadius: '5px',
                letterSpacing: '0.6px',
              }}
            >
              GATEWAY OF TALLYBIZ
            </span>
            <span style={{ fontSize: '11.5px', color: '#94a3b8', fontWeight: 700, letterSpacing: '0.5px' }}>
              {deskLabel}
            </span>
          </div>
          <h1 style={{ fontSize: '22px', fontWeight: 800, margin: '6px 0 2px 0', color: '#ffffff' }}>
            {activeCompany?.name || 'Active Company'}
          </h1>
          <p style={{ margin: 0, fontSize: '12.5px', color: '#cbd5e1' }}>
            Select a module below (or use <strong>Arrow Keys + Enter</strong>) to open full-screen workspace. Press{' '}
            <strong>Esc</strong> anytime to return here.
          </p>
        </div>

        <button
          type="button"
          onClick={onBackToCompanies}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            background: 'rgba(255,255,255,0.1)',
            color: '#f8fafc',
            border: '1px solid rgba(148, 163, 184, 0.4)',
            padding: '9px 16px',
            borderRadius: '8px',
            cursor: 'pointer',
            fontWeight: 700,
            fontSize: '13px',
          }}
        >
          <CornerUpLeft size={16} />
          <span>Switch Company (Esc)</span>
        </button>
      </div>

      {/* Grouped Module Cards */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
        {groups.map(([groupTitle, entries]) => (
          <div key={groupTitle}>
            <div
              style={{
                fontSize: '11.5px',
                fontWeight: 800,
                color: '#475569',
                letterSpacing: '0.7px',
                marginBottom: '10px',
                paddingBottom: '5px',
                borderBottom: '1px solid #e2e8f0',
              }}
            >
              {groupTitle}
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(270px, 1fr))',
                gap: '12px',
              }}
            >
              {entries.map(({ item, flatIndex }) => {
                const isSelected = flatIndex === selectedIndex;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(flatIndex)}
                    onClick={() => onSelectModule(item.key)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                      padding: '14px 16px',
                      borderRadius: '10px',
                      border: isSelected ? `2px solid ${item.accent}` : '1px solid #e2e8f0',
                      background: isSelected ? '#f0f9ff' : '#ffffff',
                      boxShadow: isSelected
                        ? '0 6px 14px rgba(2, 132, 199, 0.14)'
                        : '0 1px 3px rgba(15, 23, 42, 0.04)',
                      cursor: 'pointer',
                      textAlign: 'left',
                      transition: 'all 0.12s ease',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                      <div
                        style={{
                          width: '40px',
                          height: '40px',
                          borderRadius: '9px',
                          background: `${item.accent}18`,
                          color: item.accent,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        {item.icon}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: '14px',
                            fontWeight: 700,
                            color: '#0f172a',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '7px',
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.label}
                          </span>
                          {item.badge !== undefined && (
                            <span
                              style={{
                                background: '#ef4444',
                                color: '#ffffff',
                                fontSize: '10.5px',
                                fontWeight: 800,
                                padding: '1px 7px',
                                borderRadius: '999px',
                              }}
                            >
                              {item.badge}
                            </span>
                          )}
                        </div>
                        <div
                          style={{
                            fontSize: '11.5px',
                            color: '#64748b',
                            marginTop: '3px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.subtitle}
                        </div>
                      </div>
                    </div>

                    <ArrowRight
                      size={16}
                      style={{
                        color: isSelected ? item.accent : '#94a3b8',
                        flexShrink: 0,
                      }}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
