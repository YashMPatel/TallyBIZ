import React, { useState } from 'react';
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
  ChevronDown,
  ChevronRight,
} from 'lucide-react';

interface AppSidebarProps {
  activeTab: string;
  setActiveTab: (tab: any) => void;
  user: any;
  pendingApprovalsCount: number;
  activeUnitType?: string;
}

export const AppSidebar: React.FC<AppSidebarProps> = ({
  activeTab,
  setActiveTab,
  user,
  pendingApprovalsCount,
  activeUnitType = 'ALL',
}) => {
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    commercial: true,
    factory: true,
    accounts: true,
    governance: true,
  });

  const toggleGroup = (g: string) => setOpenGroups((prev) => ({ ...prev, [g]: !prev[g] }));

  const roleUpper = String(user?.role || '').trim().toUpperCase().replace(/\s+/g, '_');
  const isCA = roleUpper === 'CA' || roleUpper.includes('HEADOFFICE');
  const isAdmin = (roleUpper === 'ADMIN' || roleUpper === 'OWNER' || roleUpper === 'SUPERADMIN' || Boolean(user?.is_superuser)) && !isCA;
  const isExec = ['CEO', 'GM', 'MANAGER'].includes(roleUpper);
  const isAccounts = roleUpper === 'ACCOUNTS';
  const isFactoryRole = roleUpper === 'FACTORY';
  const isSalesPurRole = roleUpper === 'SALES_USER' || roleUpper === 'SALES_PURCHASE' || roleUpper === 'STAFF';

  const rawPerms = user?.custom_permissions;
  const allowedPerms: string[] = Array.isArray(rawPerms) ? rawPerms : (Array.isArray(rawPerms?.allowed) ? rawPerms.allowed : []);
  const revokedPerms: string[] = Array.isArray(rawPerms?.revoked) ? rawPerms.revoked : [];

  const canAccess = (modKey: string) => {
    if (isAdmin) return true;
    if (revokedPerms.includes(modKey)) return false;
    if (allowedPerms.includes(modKey)) return true;

    // Strict Role Lock Matrix
    if (modKey === 'users_management') return false;
    if (modKey === 'capital_loans') return isCA; // Hidden from CEO/GM/Manager/Accounts/Depts!
    if (isCA) return true;
    if (isExec) return !['capital_loans', 'users_management'].includes(modKey);
    if (isAccounts) return ['approvals', 'payments', 'bank_accounts', 'accounts', 'reports', 'gst', 'petty_cash', 'suppliers', 'customers'].includes(modKey);
    if (isFactoryRole) return ['production', 'stock', 'stock_ledger', 'petty_cash'].includes(modKey);
    if (isSalesPurRole) return ['selling', 'buying', 'customers', 'suppliers', 'returns', 'stock', 'stock_ledger', 'petty_cash'].includes(modKey);
    return false;
  };

  const unitMode = String(activeUnitType || 'ALL').toUpperCase();
  const isAll = unitMode === 'ALL';
  const isHO = unitMode === 'HO';
  const isTrading = unitMode === 'TRADING';
  const isMfg = unitMode === 'MANUFACTURING';

  const btnStyle = (tabName: string, accent = '#38bdf8') => ({
    display: 'flex',
    alignItems: 'center',
    gap: '9px',
    padding: '6px 10px 6px 16px',
    borderRadius: '6px',
    border: 'none',
    background: activeTab === tabName ? '#1e293b' : 'transparent',
    color: activeTab === tabName ? accent : '#cbd5e1',
    cursor: 'pointer',
    textAlign: 'left' as const,
    fontSize: '12px',
    fontWeight: activeTab === tabName ? 700 : 500,
    width: '100%',
    boxSizing: 'border-box' as const,
  });

  const groupHeaderStyle = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    padding: '6px 8px',
    marginTop: '6px',
    borderRadius: '6px',
    border: 'none',
    background: 'rgba(30, 41, 59, 0.55)',
    color: '#94a3b8',
    fontSize: '10.5px',
    fontWeight: 700,
    letterSpacing: '0.5px',
    textTransform: 'uppercase' as const,
    cursor: 'pointer',
  };

  const showCommercial = (isTrading || isHO || isAll) && !isFactoryRole && (
    canAccess('selling') || canAccess('buying') || canAccess('customers') || canAccess('suppliers') || canAccess('returns') || canAccess('stock')
  );
  const showFactory = (isMfg || isHO || isAll) && !isSalesPurRole && !isAccounts && (
    canAccess('production') || canAccess('stock') || canAccess('stock_ledger')
  );
  const showAccounts = (isHO || isAll) && !isSalesPurRole && !isFactoryRole && (
    canAccess('payments') || canAccess('bank_accounts') || canAccess('capital_loans') || canAccess('accounts')
  );
  const showGovernance = (isHO || isAll) && (
    canAccess('reports') || canAccess('gst') || isAdmin
  );

  return (
    <aside
      className="no-print"
      style={{
        width: '252px',
        background: '#090d16',
        color: '#f8fafc',
        padding: '14px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        height: '100vh',
        boxSizing: 'border-box',
      }}
    >
      <div>
        <h2 style={{ fontSize: '20px', fontWeight: 'bold', color: '#38bdf8', margin: '0 0 2px 8px' }}>
          TallyBIZ ERP
        </h2>
        <span style={{ fontSize: '10px', color: '#94a3b8', marginLeft: '8px', textTransform: 'uppercase', letterSpacing: '0.5px', display: 'block' }}>
          {isFactoryRole || isMfg ? 'FACTORY / PRODUCTION DESK' : isSalesPurRole || isTrading ? 'SALES & PURCHASE DESK' : isAccounts ? 'ACCOUNTS & TREASURY DESK' : isExec ? `${roleUpper} EXECUTIVE DESK` : isCA ? 'CA / AUDIT HEADOFFICE' : 'CONSOLIDATED OWNER VIEW'}
        </span>
      </div>

      <nav style={{ display: 'flex', flexDirection: 'column', gap: '2px', overflowY: 'auto', flex: 1, paddingRight: '2px' }}>
        {/* Approvals Hub (Top Priority for Executives, CA, Owner, Accounts) */}
        {(isHO || isAll) && canAccess('approvals') && (
          <button
            onClick={() => setActiveTab('approvals')}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '8px 10px',
              borderRadius: '7px',
              border: '1px solid rgba(245, 158, 11, 0.35)',
              background: activeTab === 'approvals' ? '#1e293b' : 'rgba(245, 158, 11, 0.08)',
              color: activeTab === 'approvals' ? '#f59e0b' : '#fbbf24',
              cursor: 'pointer',
              fontSize: '12px',
              fontWeight: 700,
              width: '100%',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <CheckCircle size={16} /> <span>Approvals &amp; Query Hub</span>
            </div>
            {pendingApprovalsCount > 0 && (
              <span style={{ background: '#ef4444', color: '#ffffff', fontSize: '10px', fontWeight: 'bold', padding: '1px 6px', borderRadius: '10px' }}>
                {pendingApprovalsCount}
              </span>
            )}
          </button>
        )}

        {/* Department Requests & Petty Cash (Always visible to all desks) */}
        {canAccess('petty_cash') && (
          <button onClick={() => setActiveTab('petty_cash')} style={{ ...btnStyle('petty_cash', '#a78bfa'), paddingLeft: '10px', marginTop: '4px' }}>
            <Wallet size={16} /> <span>{isAccounts || isHO ? 'Dept Requests & Cash Desk' : 'Requests & Counter Cash'}</span>
          </button>
        )}

        {/* GROUP 1: COMMERCIAL (SALES & PURCHASE) */}
        {showCommercial && (
          <div>
            <button type="button" onClick={() => toggleGroup('commercial')} style={groupHeaderStyle}>
              <span>1. Sales &amp; Purchase</span>
              {openGroups.commercial ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            {openGroups.commercial && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', marginTop: '3px' }}>
                {canAccess('selling') && (
                  <button onClick={() => setActiveTab('selling')} style={btnStyle('selling')}>
                    <ShoppingCart size={15} /> Selling (Challan &amp; Invoice)
                  </button>
                )}
                {canAccess('buying') && (
                  <button onClick={() => setActiveTab('buying')} style={btnStyle('buying')}>
                    <ShoppingBag size={15} /> Buying (Bills &amp; Requests)
                  </button>
                )}
                {canAccess('customers') && (
                  <button onClick={() => setActiveTab('customers')} style={btnStyle('customers')}>
                    <Users size={15} /> Customers
                  </button>
                )}
                {canAccess('suppliers') && (
                  <button onClick={() => setActiveTab('suppliers')} style={btnStyle('suppliers')}>
                    <Truck size={15} /> Suppliers
                  </button>
                )}
                {canAccess('returns') && (
                  <button onClick={() => setActiveTab('ReturnsTab')} style={btnStyle('ReturnsTab')}>
                    <CreditCard size={15} /> Credit &amp; Debit Notes
                  </button>
                )}
                {canAccess('stock') && (
                  <button onClick={() => setActiveTab('stock')} style={btnStyle('stock')}>
                    <Package size={15} /> Stock (Items)
                  </button>
                )}
                {canAccess('stock_ledger') && (
                  <button onClick={() => setActiveTab('stock-ledger')} style={btnStyle('stock-ledger')}>
                    <Layers size={15} /> Stock Movement Ledger
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* GROUP 2: FACTORY & PRODUCTION */}
        {showFactory && (
          <div>
            <button type="button" onClick={() => toggleGroup('factory')} style={groupHeaderStyle}>
              <span>2. Factory &amp; Production</span>
              {openGroups.factory ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            {openGroups.factory && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', marginTop: '3px' }}>
                {canAccess('production') && (
                  <button onClick={() => setActiveTab('production')} style={btnStyle('production', '#34d399')}>
                    <Factory size={15} /> Production, BOM &amp; Challan
                  </button>
                )}
                {!showCommercial && canAccess('stock') && (
                  <button onClick={() => setActiveTab('stock')} style={btnStyle('stock')}>
                    <Package size={15} /> Factory Stock &amp; Dispatch
                  </button>
                )}
                {!showCommercial && canAccess('stock_ledger') && (
                  <button onClick={() => setActiveTab('stock-ledger')} style={btnStyle('stock-ledger')}>
                    <Layers size={15} /> Factory Stock Ledger
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* GROUP 3: ACCOUNTS & TREASURY (Strictly locked out of Sales/Purchase & Factory) */}
        {showAccounts && (
          <div>
            <button type="button" onClick={() => toggleGroup('accounts')} style={groupHeaderStyle}>
              <span>3. Accounts &amp; Banking</span>
              {openGroups.accounts ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            {openGroups.accounts && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', marginTop: '3px' }}>
                {canAccess('payments') && (
                  <button onClick={() => setActiveTab('payments')} style={btnStyle('payments')}>
                    <CreditCard size={15} /> Payments &amp; Payouts
                  </button>
                )}
                {canAccess('bank_accounts') && (
                  <button onClick={() => setActiveTab('bank_accounts')} style={btnStyle('bank_accounts')}>
                    <Building2 size={15} /> Bank Accounts &amp; Loans
                  </button>
                )}
                {canAccess('capital_loans') && (
                  <button onClick={() => setActiveTab('capital_loans')} style={btnStyle('capital_loans')}>
                    <Landmark size={15} /> Partners Capital &amp; Assets
                  </button>
                )}
                {canAccess('accounts') && (
                  <button onClick={() => setActiveTab('accounts')} style={btnStyle('accounts')}>
                    <BookOpen size={15} /> General Ledger
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* GROUP 4: REPORTS, GST & GOVERNANCE */}
        {showGovernance && (
          <div>
            <button type="button" onClick={() => toggleGroup('governance')} style={groupHeaderStyle}>
              <span>4. Reports &amp; Governance</span>
              {openGroups.governance ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            {openGroups.governance && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', marginTop: '3px' }}>
                {canAccess('reports') && (
                  <button onClick={() => setActiveTab('reports')} style={btnStyle('reports')}>
                    <PieChart size={15} /> Profit &amp; Loss / Balance Sheet
                  </button>
                )}
                {canAccess('gst') && (
                  <button onClick={() => setActiveTab('gst')} style={btnStyle('gst')}>
                    <PieChart size={15} /> GST Returns (GSTR-1/3B)
                  </button>
                )}
                {isAdmin && (
                  <button onClick={() => setActiveTab('users_management')} style={btnStyle('users_management', '#f59e0b')}>
                    <Users size={15} /> Users &amp; Approval Matrix
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </nav>
    </aside>
  );
};
