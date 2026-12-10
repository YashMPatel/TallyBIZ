import React, { useState, useEffect } from 'react';
import { API_BASE } from '../utils/erpHelpers';

interface PendingProfileChange {
  first_name?: string;
  last_name?: string;
  email?: string;
  phone?: string;
  gender?: string;
  address?: string;
}

interface PendingUser {
  id: number;
  user_id: number;
  username: string;
  email: string;
  phone?: string;
  gender?: string;
  address?: string;
  first_name: string;
  last_name: string;
  role: string;
  company_id?: number | null;
  company_name?: string;
  date_joined?: string;
  is_approved?: boolean;
  pending_profile?: PendingProfileChange | null;
  custom_permissions?: string[] | { allowed?: string[]; revoked?: string[]; pending_profile?: PendingProfileChange };
}

const makeTempPassword = () => `TB@${Math.floor(1000 + Math.random() * 9000)}`;

export const UserManagementTab: React.FC = () => {
  const [pendingUsers, setPendingUsers] = useState<PendingUser[]>([]);
  const [crossGranted, setCrossGranted] = useState<any[]>([]);
  const [crossEligible, setCrossEligible] = useState<any[]>([]);
  const [selectedCrossProfileId, setSelectedCrossProfileId] = useState<string>('');
  const [units, setUnits] = useState<Array<{ id: number; name: string; unit_type: string }>>([]);
  const [selectedUnits, setSelectedUnits] = useState<Record<number, string>>({});
  const [staffUnitId, setStaffUnitId] = useState<string>('');
  const [limits, setLimits] = useState({ manager_limit: 25000, gm_limit: 100000, ceo_limit: 500000, ca_limit: 1000000 });
  const [savingLimits, setSavingLimits] = useState(false);
  const [loading, setLoading] = useState(false);
  const [selectedRoles, setSelectedRoles] = useState<Record<number, string>>({});
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [customPermsMap, setCustomPermsMap] = useState<Record<number, { allowed: string[]; revoked: string[] }>>({});
  const [expandedUserId, setExpandedUserId] = useState<number | null>(null);
  const [staffUsername, setStaffUsername] = useState('');
  const [staffFullName, setStaffFullName] = useState('');
  const [staffPhone, setStaffPhone] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffRole, setStaffRole] = useState('Sales User');
  const [staffTempPassword, setStaffTempPassword] = useState(() => makeTempPassword());
  const [creatingStaff, setCreatingStaff] = useState(false);
  const [createdCredsText, setCreatedCredsText] = useState('');

  const authHeaders = () => {
    const token = localStorage.getItem('access_token');
    return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  };

  const ALL_MODULES = [
    { key: 'approvals', label: 'Approvals Hub', salesDefault: false, mgrDefault: true, adminOnly: false },
    { key: 'selling', label: 'Selling (Invoices & Orders)', salesDefault: true, mgrDefault: true, adminOnly: false },
    { key: 'buying', label: 'Buying (Bills & Requests)', salesDefault: false, mgrDefault: true, adminOnly: false },
    { key: 'customers', label: 'Customers', salesDefault: true, mgrDefault: true, adminOnly: false },
    { key: 'suppliers', label: 'Suppliers', salesDefault: false, mgrDefault: true, adminOnly: false },
    { key: 'returns', label: 'Credit & Debit Notes', salesDefault: true, mgrDefault: true, adminOnly: false },
    { key: 'production', label: 'Production & BOM', salesDefault: true, mgrDefault: true, adminOnly: false },
    { key: 'stock', label: 'Stock (Items)', salesDefault: true, mgrDefault: true, adminOnly: false },
    { key: 'stock_ledger', label: 'Stock Movement Ledger', salesDefault: false, mgrDefault: true, adminOnly: false },
    { key: 'petty_cash', label: 'Petty Cash & Requests', salesDefault: true, mgrDefault: true, adminOnly: false },
    { key: 'payments', label: 'Payments (HO Central)', salesDefault: false, mgrDefault: true, adminOnly: false },
    { key: 'bank_accounts', label: 'Bank Accounts (Statements)', salesDefault: false, mgrDefault: true, adminOnly: false },
    { key: 'capital_loans', label: 'Partners, Capital & Loans', salesDefault: false, mgrDefault: true, adminOnly: false },
    { key: 'accounts', label: 'General Ledger', salesDefault: false, mgrDefault: true, adminOnly: false },
    { key: 'reports', label: 'Profit & Loss / Balance Sheet', salesDefault: false, mgrDefault: true, adminOnly: false },
    { key: 'gst', label: 'GST Returns (GSTR-1/3B)', salesDefault: false, mgrDefault: true, adminOnly: false },
    { key: 'users_management', label: 'Users & Permissions', salesDefault: false, mgrDefault: false, adminOnly: true },
  ];

  const isRoleDefault = (roleStr: string, mod: typeof ALL_MODULES[0]) => {
    const r = String(roleStr || '').trim().toUpperCase().replace(/\s+/g, '_');
    if (r === 'ADMIN' || r === 'OWNER') return true;
    if (r === 'CA' || r.includes('HEADOFFICE')) return mod.key !== 'users_management';
    if (r === 'CEO' || r === 'GM' || r === 'MANAGER') return !['users_management', 'capital_loans'].includes(mod.key);
    if (r === 'ACCOUNTS') return ['approvals', 'payments', 'bank_accounts', 'accounts', 'reports', 'gst', 'petty_cash', 'suppliers', 'customers'].includes(mod.key);
    if (r === 'FACTORY') return ['production', 'stock', 'stock_ledger', 'petty_cash'].includes(mod.key);
    return ['selling', 'buying', 'customers', 'suppliers', 'returns', 'stock', 'stock_ledger', 'petty_cash'].includes(mod.key);
  };

  const isModuleChecked = (u: PendingUser, m: typeof ALL_MODULES[0]) => {
    const activeRole = selectedRoles[u.id] || u.role || 'Sales User';
    const rUpper = String(activeRole || '').trim().toUpperCase().replace(/\s+/g, '_');
    if (rUpper === 'ADMIN') return true;
    const entry = customPermsMap[u.id] || { allowed: [], revoked: [] };
    if (entry.revoked.includes(m.key)) return false;
    return isRoleDefault(activeRole, m) || entry.allowed.includes(m.key);
  };

  const getActivePermCount = (u: PendingUser) => {
    return ALL_MODULES.filter((m) => isModuleChecked(u, m)).length;
  };

  const togglePerm = (u: PendingUser, m: typeof ALL_MODULES[0]) => {
    const activeRole = selectedRoles[u.id] || u.role || 'Sales User';
    const byRole = isRoleDefault(activeRole, m);
    const entry = customPermsMap[u.id] || { allowed: [], revoked: [] };
    const currentlyChecked = isModuleChecked(u, m);

    let nextAllowed = [...entry.allowed];
    let nextRevoked = [...entry.revoked];

    if (currentlyChecked) {
      nextAllowed = nextAllowed.filter((k) => k !== m.key);
      if (byRole && !nextRevoked.includes(m.key)) nextRevoked.push(m.key);
    } else {
      nextRevoked = nextRevoked.filter((k) => k !== m.key);
      if (!byRole && !nextAllowed.includes(m.key)) nextAllowed.push(m.key);
    }
    setCustomPermsMap({ ...customPermsMap, [u.id]: { allowed: nextAllowed, revoked: nextRevoked } });
  };

  const fetchPendingUsers = async () => {
    setLoading(true);
    try {
      const activeComp = localStorage.getItem('active_company_id') || '';
      const res = await fetch(`${API_BASE}/accounts/users/pending/?include_all=1&company_id=${activeComp}`, { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data) ? data : (data.users || data.results || []);
        setPendingUsers(list);

        // Pre-fill selection defaults
        const rMap: Record<number, string> = {};
        const uMap: Record<number, string> = {};
        list.forEach((u: any) => {
          rMap[u.id] = u.role || 'SALES_PURCHASE';
          uMap[u.id] = u.assigned_unit_id ? String(u.assigned_unit_id) : 'ALL';
        });
        setSelectedRoles(rMap);
        setSelectedUnits(uMap);
        const pMap: Record<number, { allowed: string[]; revoked: string[] }> = {};
        list.forEach((u: PendingUser) => {
          const raw = u.custom_permissions;
          if (Array.isArray(raw)) pMap[u.id] = { allowed: raw, revoked: [] };
          else if (raw && typeof raw === 'object') pMap[u.id] = { allowed: raw.allowed || [], revoked: raw.revoked || [] };
          else pMap[u.id] = { allowed: [], revoked: [] };
        });
        setCustomPermsMap(pMap);
      }
      const ccRes = await fetch(`${API_BASE}/accounts/users/cross-company/?company_id=${activeComp}`, { headers: authHeaders() });
      if (ccRes.ok) {
        const ccData = await ccRes.json();
        setCrossGranted(ccData.granted || []);
        setCrossEligible(ccData.eligible || []);
        setSelectedCrossProfileId((ccData.eligible || [])[0]?.profile_id ? String((ccData.eligible || [])[0].profile_id) : '');
      }
    } catch (err) {
      console.error('Failed to fetch pending users:', err);
    } finally {
      setLoading(false);
    }
  };

  const fetchCompanies = async () => {
    try {
      const uRes = await fetch(`${API_BASE}/accounts/units/`, { headers: authHeaders() });
      if (uRes.ok) {
        const uData = await uRes.json();
        setUnits(Array.isArray(uData) ? uData : []);
      }
      const lRes = await fetch(`${API_BASE}/accounts/approval-limits/`, { headers: authHeaders() });
      if (lRes.ok) {
        const lData = await lRes.json();
        setLimits({
          manager_limit: Number(lData.manager_limit ?? 25000),
          gm_limit: Number(lData.gm_limit ?? 100000),
          ceo_limit: Number(lData.ceo_limit ?? 500000),
          ca_limit: Number(lData.ca_limit ?? 1000000),
        });
      }
    } catch (err) {
      console.error('Failed to fetch companies/limits:', err);
    }
  };

  const handleSaveLimits = async () => {
    setSavingLimits(true);
    try {
      const res = await fetch(`${API_BASE}/accounts/approval-limits/`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(limits),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Failed to save limits');
      setSuccessMsg('Approval Limit Matrix saved! ₹0 levels will auto-forward upward.');
      setTimeout(() => setSuccessMsg(null), 4000);
    } catch (err: any) {
      alert(err.message || 'Could not save limits');
    } finally {
      setSavingLimits(false);
    }
  };

  useEffect(() => {
    fetchPendingUsers();
    fetchCompanies();
  }, []);

  const handleCreateSubUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!staffUsername.trim()) return alert('Fixed User ID is required.');
    setCreatingStaff(true);
    try {
      const activeCompId = localStorage.getItem('active_company_id') || '';
      const parts = staffFullName.trim().split(/\s+/);
      const res = await fetch(`${API_BASE}/accounts/users/create-staff/`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          company_id: activeCompId,
          username: staffUsername.trim(),
          password: staffTempPassword.trim(),
          first_name: parts[0] || staffUsername.trim(),
          last_name: parts.slice(1).join(' '),
          phone: staffPhone.trim(),
          email: staffEmail.trim(),
          role: staffRole,
          assigned_unit_id: staffUnitId || null,
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Failed to create sub-user');
      const shareText = `TallyBIZ Login (${d.company_name})\nURL: ${window.location.origin}/\nUser ID (Fixed): ${d.username}\nTemp Password: ${staffTempPassword.trim()}`;
      setCreatedCredsText(shareText);
      if (navigator.clipboard) await navigator.clipboard.writeText(shareText).catch(() => {});
      setSuccessMsg(`Sub-user "${d.username}" created & login details copied!`);
      setTimeout(() => setSuccessMsg(null), 5000);
      setStaffUsername('');
      setStaffFullName('');
      setStaffPhone('');
      setStaffEmail('');
      setStaffTempPassword(makeTempPassword());
      fetchPendingUsers();
    } catch (err: any) {
      alert(err.message || 'Could not create sub-user');
    } finally {
      setCreatingStaff(false);
    }
  };

  const handleProfileApproval = async (user: PendingUser, decision: 'profile_approve' | 'profile_reject') => {
    const res = await fetch(`${API_BASE}/accounts/users/${user.id}/`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ action: decision }),
    });
    if (res.ok) {
      setSuccessMsg(decision === 'profile_approve' ? `Approved profile update for @${user.username}` : `Rejected profile update for @${user.username}`);
      setTimeout(() => setSuccessMsg(null), 4000);
      fetchPendingUsers();
    }
  };

  const handleResetPassword = async (user: PendingUser) => {
    const newPw = window.prompt(`New Temporary Password for @${user.username}:`, makeTempPassword());
    if (!newPw || newPw.trim().length < 4) return;
    const res = await fetch(`${API_BASE}/accounts/users/${user.id}/`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ action: 'reset_password', new_password: newPw.trim() }),
    });
    if (res.ok) {
      const shareText = `TallyBIZ Password Reset\nURL: ${window.location.origin}/\nUser ID: ${user.username}\nTemp Password: ${newPw.trim()}`;
      if (navigator.clipboard) await navigator.clipboard.writeText(shareText).catch(() => {});
      setSuccessMsg(`Temp password set for @${user.username} & copied!`);
      setTimeout(() => setSuccessMsg(null), 5000);
    }
  };

  const handleGrantCrossAccess = async () => {
    if (!selectedCrossProfileId) return;
    const activeCompId = localStorage.getItem('active_company_id') || '';
    const res = await fetch(`${API_BASE}/accounts/users/${selectedCrossProfileId}/`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ action: 'grant_company_access', company_id: activeCompId }),
    });
    const d = await res.json();
    if (res.ok) {
      setSuccessMsg(d.message || 'Cross-company access granted!');
      setTimeout(() => setSuccessMsg(null), 4000);
      fetchPendingUsers();
    } else {
      alert(d.error || 'Could not grant access');
    }
  };

  const handleRevokeCrossAccess = async (profileId: number, username: string) => {
    if (!window.confirm(`Remove this company's access from @${username}?`)) return;
    const activeCompId = localStorage.getItem('active_company_id') || '';
    const res = await fetch(`${API_BASE}/accounts/users/${profileId}/`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ action: 'revoke_company_access', company_id: activeCompId }),
    });
    const d = await res.json();
    if (res.ok) {
      setSuccessMsg(d.message || 'Access revoked.');
      setTimeout(() => setSuccessMsg(null), 4000);
      fetchPendingUsers();
    } else {
      alert(d.error || 'Could not revoke access');
    }
  };

  const handleApprove = async (user: PendingUser) => {
    const role = selectedRoles[user.id] || user.role || 'Sales User';
    const company_id = Number(localStorage.getItem('active_company_id') || user.company_id || 0) || null;

    try {
      const res = await fetch(`${API_BASE}/accounts/users/${user.id}/approve/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, company_id, assigned_unit_id: selectedUnits[user.id] || 'ALL', custom_permissions: customPermsMap[user.id] || { allowed: [], revoked: [] }, action: 'approve' }),
      });

      if (res.ok) {
        setSuccessMsg(`User ${user.username} approved successfully!`);
        setTimeout(() => setSuccessMsg(null), 4000);
        fetchPendingUsers();
      } else {
        alert('Failed to approve user.');
      }
    } catch (err) {
      console.error('Approve error:', err);
    }
  };

  const handleReject = async (user: PendingUser) => {
    if (!window.confirm(`Are you sure you want to reject and remove registration for ${user.username}?`)) return;

    try {
      const res = await fetch(`${API_BASE}/accounts/users/${user.id}/reject/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reject' }),
      });

      if (res.ok) {
        fetchPendingUsers();
      }
    } catch (err) {
      console.error('Reject error:', err);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Header Banner */}
      <div style={{
        backgroundColor: '#ffffff',
        border: '1px solid #e2e8f0',
        borderRadius: '10px',
        padding: '18px 24px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        boxShadow: '0 1px 3px rgba(0,0,0,0.03)'
      }}>
        <div>
          <h2 style={{ fontSize: '17px', fontWeight: 700, color: '#0f172a', margin: 0 }}>
            User Management &amp; Access Control (RBAC)
          </h2>
          <p style={{ fontSize: '13px', color: '#64748b', margin: '4px 0 0 0' }}>
            Review pending signups, assign company access, define roles, and approve user accounts
          </p>
        </div>

        <button
          onClick={fetchPendingUsers}
          disabled={loading}
          style={{
            padding: '7px 14px',
            fontSize: '12px',
            fontWeight: 600,
            color: '#0284c7',
            backgroundColor: '#f0f9ff',
            border: '1px solid #bae6fd',
            borderRadius: '6px',
            cursor: 'pointer',
          }}
        >
          {loading ? 'Refreshing...' : '🔄 Refresh Queue'}
        </button>
      </div>

      {/* Owner Approval Limit Matrix (Auto-Forward Ladder) */}
      <div style={{ backgroundColor: '#ffffff', border: '1px solid #fde68a', borderRadius: '10px', padding: '16px 20px', boxShadow: '0 1px 3px rgba(0,0,0,0.03)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
          <div>
            <div style={{ fontSize: '14px', fontWeight: 700, color: '#92400e' }}>
              ⚖️ Approval Limit Matrix (Transaction Authority Ladder)
            </div>
            <div style={{ fontSize: '12px', color: '#78350f', marginTop: '2px' }}>
              Set max ₹ approval per role. If set to <strong>₹0</strong>, requests automatically bypass that role and forward upward. Above CA limit goes strictly to Owner.
            </div>
          </div>
          <button
            type="button"
            onClick={handleSaveLimits}
            disabled={savingLimits}
            style={{ padding: '7px 16px', borderRadius: '6px', border: 'none', backgroundColor: '#d97706', color: '#fff', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
          >
            {savingLimits ? 'Saving...' : '💾 Save Approval Limits'}
          </button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px' }}>
          <div style={{ background: '#fffbeb', padding: '10px 12px', borderRadius: '8px', border: '1px solid #fcd34d' }}>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#92400e', marginBottom: '4px' }}>1. Manager Max Limit (₹)</label>
            <input type="number" min="0" step="1000" value={limits.manager_limit} onChange={(e) => setLimits({ ...limits, manager_limit: Number(e.target.value) })}
              style={{ width: '100%', padding: '6px 8px', borderRadius: '5px', border: '1px solid #f59e0b', fontSize: '13px', fontWeight: 700, boxSizing: 'border-box' }} />
          </div>
          <div style={{ background: '#fffbeb', padding: '10px 12px', borderRadius: '8px', border: '1px solid #fcd34d' }}>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#92400e', marginBottom: '4px' }}>2. GM Max Limit (₹)</label>
            <input type="number" min="0" step="5000" value={limits.gm_limit} onChange={(e) => setLimits({ ...limits, gm_limit: Number(e.target.value) })}
              style={{ width: '100%', padding: '6px 8px', borderRadius: '5px', border: '1px solid #f59e0b', fontSize: '13px', fontWeight: 700, boxSizing: 'border-box' }} />
          </div>
          <div style={{ background: '#fffbeb', padding: '10px 12px', borderRadius: '8px', border: '1px solid #fcd34d' }}>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#92400e', marginBottom: '4px' }}>3. CEO Max Limit (₹)</label>
            <input type="number" min="0" step="10000" value={limits.ceo_limit} onChange={(e) => setLimits({ ...limits, ceo_limit: Number(e.target.value) })}
              style={{ width: '100%', padding: '6px 8px', borderRadius: '5px', border: '1px solid #f59e0b', fontSize: '13px', fontWeight: 700, boxSizing: 'border-box' }} />
          </div>
          <div style={{ background: '#fffbeb', padding: '10px 12px', borderRadius: '8px', border: '1px solid #fcd34d' }}>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#92400e', marginBottom: '4px' }}>4. CA Max Limit (₹5L–₹10L)</label>
            <input type="number" min="0" step="25000" value={limits.ca_limit} onChange={(e) => setLimits({ ...limits, ca_limit: Number(e.target.value) })}
              style={{ width: '100%', padding: '6px 8px', borderRadius: '5px', border: '1px solid #f59e0b', fontSize: '13px', fontWeight: 700, boxSizing: 'border-box' }} />
          </div>
          <div style={{ background: '#f0fdf4', padding: '10px 12px', borderRadius: '8px', border: '1px solid #86efac' }}>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#166534', marginBottom: '4px' }}>5. Owner / Admin</label>
            <div style={{ padding: '6px 8px', fontSize: '13px', fontWeight: 800, color: '#15803d' }}>UNLIMITED (Final)</div>
          </div>
        </div>
      </div>

      {/* Direct Sub-User Creation (Fixed ID + Temporary Password) */}
      <form onSubmit={handleCreateSubUser} style={{ backgroundColor: '#ffffff', border: '1px solid #bae6fd', borderRadius: '10px', padding: '16px 20px' }}>
        <div style={{ fontSize: '14px', fontWeight: 700, color: '#0f172a', marginBottom: '4px' }}>
          ➕ Create Sub-User (Fixed ID &amp; Temporary Password)
        </div>
        <div style={{ fontSize: '12px', color: '#64748b', marginBottom: '12px' }}>
          Login URL stays <strong>{window.location.origin}/</strong>. Sub-user ID is permanently fixed; profile updates require your approval.
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px', alignItems: 'end' }}>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#0369a1', marginBottom: '4px' }}>Fixed User ID *</label>
            <input type="text" required placeholder="HO-Ratan / Sales-Rohit" value={staffUsername} onChange={(e) => setStaffUsername(e.target.value)}
              style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid #7dd3fc', background: '#f0f9ff', fontSize: '12px', fontWeight: 600, boxSizing: 'border-box' }} />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>Staff Full Name</label>
            <input type="text" placeholder="Rohit Patel" value={staffFullName} onChange={(e) => setStaffFullName(e.target.value)}
              style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }} />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>Phone Number</label>
            <input type="text" placeholder="9876543210" value={staffPhone} onChange={(e) => setStaffPhone(e.target.value)}
              style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }} />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>Email ID</label>
            <input type="email" placeholder="rohit@company.com" value={staffEmail} onChange={(e) => setStaffEmail(e.target.value)}
              style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px', boxSizing: 'border-box' }} />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>Role</label>
            <select value={staffRole} onChange={(e) => setStaffRole(e.target.value)}
              style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px', background: '#fff' }}>
              <option value="SALES_PURCHASE">Sales &amp; Purchase Dept</option>
              <option value="FACTORY">Factory / Production Unit</option>
              <option value="ACCOUNTS">Accounts &amp; Treasury</option>
              <option value="MANAGER">Manager</option>
              <option value="GM">General Manager (GM)</option>
              <option value="CEO">CEO</option>
              <option value="CA">Chartered Accountant (CA)</option>
              <option value="ADMIN">Owner / Admin (Co-Admin)</option>
              <option value="ADMIN">Owner / Admin</option>
            </select>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#0369a1', marginBottom: '4px' }}>Division Lock</label>
            <select value={staffUnitId} onChange={(e) => setStaffUnitId(e.target.value)}
              style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid #7dd3fc', fontSize: '12px', background: '#f0f9ff' }}>
              <option value="">All Divisions (HO / Exec)</option>
              {units.map((un) => (
                <option key={un.id} value={un.id}>{un.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>Temp Password *</label>
            <div style={{ display: 'flex', gap: '4px' }}>
              <input type="text" required value={staffTempPassword} onChange={(e) => setStaffTempPassword(e.target.value)}
                style={{ width: '100%', padding: '7px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px', fontFamily: 'monospace', fontWeight: 700, boxSizing: 'border-box' }} />
              <button type="button" onClick={() => setStaffTempPassword(makeTempPassword())}
                style={{ padding: '0 8px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#f8fafc', cursor: 'pointer' }}>🎲</button>
            </div>
          </div>
          <button type="submit" disabled={creatingStaff}
            style={{ padding: '8px 14px', borderRadius: '6px', border: 'none', backgroundColor: '#0284c7', color: '#fff', fontSize: '12px', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}>
            {creatingStaff ? 'Creating...' : 'Create & Copy Login'}
          </button>
        </div>
        {createdCredsText && (
          <div style={{ marginTop: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', background: '#f0fdf4', padding: '8px 12px', borderRadius: '6px', border: '1px solid #86efac' }}>
            <pre style={{ margin: 0, fontSize: '11.5px', color: '#14532d', fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>{createdCredsText}</pre>
            <button type="button" onClick={() => { if (navigator.clipboard) navigator.clipboard.writeText(createdCredsText); setSuccessMsg('Credentials copied!'); }}
              style={{ padding: '5px 10px', borderRadius: '5px', border: 'none', background: '#16a34a', color: '#fff', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}>Copy</button>
          </div>
        )}
      </form>

      {successMsg && (
        <div style={{
          backgroundColor: '#f0fdf4',
          border: '1px solid #bbf7d0',
          color: '#15803d',
          padding: '12px 18px',
          borderRadius: '8px',
          fontSize: '13px',
          fontWeight: 600,
        }}>
          ✅ {successMsg}
        </div>
      )}

      {/* Pending Approval Requests */}
      {(() => {
        const pendingList = pendingUsers.filter((u) => !u.is_approved && (u as any).is_active !== false);
        return pendingList.length === 0 ? (
        <div style={{
          backgroundColor: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: '10px',
          padding: '40px',
          textAlign: 'center',
          color: '#16a34a',
          fontSize: '14px',
          fontWeight: 600,
        }}>
          ✅ No pending signups. All users have been approved!
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ fontSize: '13px', fontWeight: 700, color: '#334155' }}>
            Pending Approval Requests ({pendingList.length})
          </div>

          {pendingList.map((u) => (
            <div
              key={u.id}
              style={{
                backgroundColor: '#ffffff',
                border: '1px solid #e2e8f0',
                borderRadius: '10px',
                padding: '18px 24px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '16px',
                boxShadow: '0 1px 3px rgba(0,0,0,0.04)'
              }}
            >
              {/* User Identity */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: '220px' }}>
                <div style={{
                  width: '42px',
                  height: '42px',
                  borderRadius: '50%',
                  backgroundColor: '#f59e0b',
                  color: '#ffffff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontWeight: 700,
                  fontSize: '16px',
                }}>
                  {u.username.substring(0, 2).toUpperCase()}
                </div>
                <div>
                  <div style={{ fontSize: '14px', fontWeight: 700, color: '#0f172a' }}>
                    {u.first_name ? `${u.first_name} ${u.last_name}` : u.username}
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                    @{u.username} • {u.email || 'No email provided'}
                  </div>
                </div>
              </div>

              {/* Role Selection */}
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#64748b', marginBottom: '4px' }}>
                  Assign Role
                </label>
                <select
                  value={selectedRoles[u.id] || u.role || 'Sales User'}
                  onChange={(e) => setSelectedRoles({ ...selectedRoles, [u.id]: e.target.value })}
                  style={{
                    padding: '6px 12px',
                    fontSize: '12px',
                    borderRadius: '6px',
                    border: '1px solid #cbd5e1',
                    backgroundColor: '#ffffff',
                    color: '#0f172a',
                    fontWeight: 500,
                  }}
                >
                  <option value="Admin">Admin</option>
                  <option value="Headoffice (CA)">Headoffice (CA)</option>
                  <option value="Manager">Manager</option>
                  <option value="Sales User">Sales User</option>
                  <option value="Staff">Staff</option>
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#64748b', marginBottom: '4px' }}>
                  Company Lock
                </label>
                <div style={{ padding: '6px 10px', fontSize: '12px', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: '#f8fafc', color: '#0f172a', fontWeight: 600 }}>
                  {u.company_name && u.company_name !== 'Unassigned' ? u.company_name : (localStorage.getItem('active_company_name') || 'Active Company')}
                </div>
              </div>

              {/* Action Buttons */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button
                  onClick={() => handleReject(u)}
                  style={{
                    padding: '7px 14px',
                    fontSize: '12px',
                    fontWeight: 600,
                    color: '#dc2626',
                    backgroundColor: '#fef2f2',
                    border: '1px solid #fecaca',
                    borderRadius: '6px',
                    cursor: 'pointer',
                  }}
                >
                  Reject
                </button>

                <button
                  onClick={() => handleApprove(u)}
                  style={{
                    padding: '7px 18px',
                    fontSize: '12px',
                    fontWeight: 600,
                    color: '#ffffff',
                    backgroundColor: '#16a34a',
                    border: '1px solid #15803d',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    boxShadow: '0 1px 2px rgba(22, 163, 74, 0.2)',
                  }}
                >
                  ✓ Approve User
                </button>
              </div>
            </div>
          ))}
        </div>
        );
      })()}

            {/* Cross-Company Access Visibility & Grant Panel (Owner / CA / CEO / GM only) */}
      <div style={{ backgroundColor: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '14px 18px', marginBottom: '20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: '#0f172a' }}>
              Cross-Company Access (Owner / CA / CEO / GM)
            </h3>
            <p style={{ margin: '2px 0 0', fontSize: '11.5px', color: '#475569' }}>
              Shows external Owners, CAs, CEOs, or GMs allowed to open this company from the Company Gateway using their single login. Operational staff stay strictly locked to one company.
            </p>
          </div>
          {crossEligible.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <select
                value={selectedCrossProfileId}
                onChange={(e) => setSelectedCrossProfileId(e.target.value)}
                style={{ padding: '6px 10px', fontSize: '12px', borderRadius: '6px', border: '1px solid #94a3b8', backgroundColor: '#fff', fontWeight: 600 }}
              >
                {crossEligible.map((el) => (
                  <option key={el.profile_id} value={String(el.profile_id)}>
                    @{el.username} — {el.role} ({el.home_company})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={handleGrantCrossAccess}
                style={{ padding: '6px 12px', fontSize: '12px', fontWeight: 700, backgroundColor: '#0284c7', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer' }}
              >
                + Allow This Company
              </button>
            </div>
          )}
        </div>
        {crossGranted.length === 0 ? (
          <div style={{ fontSize: '12px', color: '#64748b', fontStyle: 'italic' }}>
            No external CA, CEO, GM, or Admin has been granted cross-company access to this company yet.
          </div>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {crossGranted.map((g) => (
              <div key={g.user_id} style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '5px 10px', backgroundColor: '#e0f2fe', border: '1px solid #7dd3fc', borderRadius: '999px', fontSize: '12px', color: '#0369a1', fontWeight: 600 }}>
                <span>@{g.username} ({g.role}) • Home: {g.home_company}</span>
                {!['ADMIN', 'OWNER', 'SUPERADMIN'].includes(String(g.role || '').trim().toUpperCase()) && (
                <button
                  type="button"
                  onClick={() => handleRevokeCrossAccess(g.profile_id, g.username)}
                  title="Revoke access to this company"
                  style={{ border: 'none', background: '#bae6fd', color: '#0c4a6e', borderRadius: '50%', width: '18px', height: '18px', cursor: 'pointer', fontWeight: 800, lineHeight: 1 }}
                >
                  ×
                </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Approved / Active Users List */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '8px' }}>
        <div style={{ fontSize: '14px', fontWeight: 700, color: '#0f172a' }}>
          Approved / Active Users ({pendingUsers.filter((u) => u.is_approved && (u as any).is_active !== false).length})
        </div>
        {pendingUsers.filter((u) => u.is_approved && (u as any).is_active !== false).map((u) => (
          <div
            key={u.id}
            style={{
              backgroundColor: '#ffffff',
              border: '1px solid #e2e8f0',
              borderRadius: '10px',
              padding: '14px 20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: '220px' }}>
              <div style={{ width: '38px', height: '38px', borderRadius: '50%', backgroundColor: '#10b981', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: '14px' }}>
                {u.username.substring(0, 2).toUpperCase()}
              </div>
              <div>
                <div style={{ fontSize: '14px', fontWeight: 700, color: '#0f172a' }}>
                  {u.first_name ? `${u.first_name} ${u.last_name}` : u.username}
                </div>
                <div style={{ fontSize: '12px', color: '#475569', marginTop: '2px' }}>
                  <strong style={{ color: '#0369a1' }}>ID: {u.username}</strong> • 📞 {u.phone || 'No phone'} • ✉️ {u.email || 'No email'}
                </div>
                {u.address && <div style={{ fontSize: '11px', color: '#64748b' }}>📍 {u.address}</div>}
                {u.pending_profile && (
                  <div style={{ marginTop: '6px', padding: '6px 10px', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: '6px', fontSize: '11px', color: '#92400e' }}>
                    <strong>Profile Update Pending:</strong> {u.pending_profile.first_name} {u.pending_profile.last_name} | 📞 {u.pending_profile.phone || '-'} | ✉️ {u.pending_profile.email || '-'}
                    <div style={{ marginTop: '4px', display: 'flex', gap: '6px' }}>
                      <button type="button" onClick={() => handleProfileApproval(u, 'profile_approve')} style={{ padding: '3px 8px', background: '#16a34a', color: '#fff', border: 'none', borderRadius: '4px', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}>✓ Approve Profile</button>
                      <button type="button" onClick={() => handleProfileApproval(u, 'profile_reject')} style={{ padding: '3px 8px', background: '#dc2626', color: '#fff', border: 'none', borderRadius: '4px', fontSize: '11px', fontWeight: 600, cursor: 'pointer' }}>Reject</button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {(() => {
              const isFixedOwner = Boolean((u as any).is_superuser || (u as any).is_main_owner);
              if (isFixedOwner) {
                return (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <span style={{ padding: '6px 12px', fontSize: '12px', fontWeight: 700, color: '#166534', backgroundColor: '#dcfce7', border: '1px solid #86efac', borderRadius: '6px' }}>
                      👑 Owner / Admin (Fixed)
                    </span>
                    <span style={{ padding: '6px 12px', fontSize: '12px', fontWeight: 600, color: '#0369a1', backgroundColor: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '6px' }}>
                      All Divisions (Consolidated)
                    </span>
                    <span style={{ padding: '6px 12px', fontSize: '12px', fontWeight: 700, color: '#334155', backgroundColor: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px' }}>
                      🔒 Full Permissions ({ALL_MODULES.length}/{ALL_MODULES.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => handleResetPassword(u)}
                      style={{ padding: '7px 10px', fontSize: '12px', fontWeight: 600, color: '#b45309', backgroundColor: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', cursor: 'pointer' }}
                    >
                      🔑 Reset Password
                    </button>
                  </div>
                );
              }
              return (
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#64748b', marginBottom: '3px' }}>Role</label>
                <select
                  value={selectedRoles[u.id] || u.role || 'Sales User'}
                  onChange={(e) => setSelectedRoles({ ...selectedRoles, [u.id]: e.target.value })}
                  style={{ padding: '6px 10px', fontSize: '12px', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: '#fff' }}
                >
              <option value="SALES_PURCHASE">Sales &amp; Purchase Dept</option>
              <option value="FACTORY">Factory / Production Unit</option>
              <option value="ACCOUNTS">Accounts &amp; Treasury</option>
              <option value="MANAGER">Manager</option>
              <option value="GM">General Manager (GM)</option>
              <option value="CEO">CEO</option>
              <option value="CA">Chartered Accountant (CA)</option>
              <option value="ADMIN">Owner / Admin (Co-Admin)</option>
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#64748b', marginBottom: '3px' }}>Company Lock</label>
                <div style={{ padding: '6px 10px', fontSize: '12px', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: '#f8fafc', color: '#334155', fontWeight: 600 }}>
                  {localStorage.getItem('active_company_name') || u.company_name || 'Active Company'}
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 600, color: '#0369a1', marginBottom: '3px' }}>Division Lock</label>
                <select
                  value={selectedUnits[u.id] || 'ALL'}
                  onChange={(e) => setSelectedUnits({ ...selectedUnits, [u.id]: e.target.value })}
                  style={{ padding: '6px 10px', fontSize: '12px', borderRadius: '6px', border: '1px solid #7dd3fc', backgroundColor: '#f0f9ff', minWidth: '140px', fontWeight: 600 }}
                >
                  <option value="ALL">All Divisions (Consolidated)</option>
                  {units.map((un) => (
                    <option key={un.id} value={String(un.id)}>{un.name}</option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={() => handleResetPassword(u)}
                style={{ marginTop: '16px', padding: '7px 10px', fontSize: '12px', fontWeight: 600, color: '#b45309', backgroundColor: '#fffbeb', border: '1px solid #fde68a', borderRadius: '6px', cursor: 'pointer' }}
              >
                🔑 Reset Password
              </button>

              <button
                type="button"
                onClick={() => setExpandedUserId(expandedUserId === u.id ? null : u.id)}
                style={{ marginTop: '16px', padding: '7px 12px', fontSize: '12px', fontWeight: 600, color: '#0f172a', backgroundColor: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', cursor: 'pointer' }}
              >
                {expandedUserId === u.id ? 'Hide Permissions' : `Permissions (${getActivePermCount(u)}/${ALL_MODULES.length})`}
              </button>

              <button
                onClick={() => handleApprove(u)}
                style={{ marginTop: '16px', padding: '7px 14px', fontSize: '12px', fontWeight: 600, color: '#fff', backgroundColor: '#2563eb', border: 'none', borderRadius: '6px', cursor: 'pointer' }}
              >
                Save
              </button>

              {(() => {
                let caller: any = {};
                try { caller = JSON.parse(localStorage.getItem('user') || '{}'); } catch {}
                const cRole = String(caller?.role || '').trim().toUpperCase();
                const isCallerSuper = Boolean(caller?.is_superuser || caller?.is_staff || cRole === 'ADMIN' || cRole === 'SUPERADMIN' || cRole === 'OWNER' || !cRole);
                const isTargetSuper = Boolean((u as any).is_superuser || (u as any).is_main_owner || String(caller?.username || '') === String(u.username || ''));
                if (!isCallerSuper || isTargetSuper) return null;
                return (
                  <button
                    type="button"
                    onClick={async () => {
                      if (!window.confirm(`Deactivate user "${u.username}"?\n\n• All permissions will be removed immediately\n• Login password will be auto-rotated (locked)\n• Moved to Inactive Users section\n• All past invoices & vouchers remain 100% safe`)) return;
                      try {
                        const res = await fetch(`${API_BASE}/accounts/users/${u.id}/deactivate/`, {
                          method: 'POST',
                          headers: authHeaders(),
                          body: JSON.stringify({ action: 'deactivate' }),
                        });
                        const d = await res.json().catch(() => ({}));
                        if (!res.ok) {
                          alert(d?.error || 'Failed to deactivate user.');
                          return;
                        }
                        alert(d?.message || `User "${u.username}" moved to Inactive Users.`);
                        void fetchPendingUsers();
                      } catch {
                        alert('Network error while deactivating user.');
                      }
                    }}
                    title="Deactivate User (Superadmin Only)"
                    style={{ marginTop: '16px', padding: '7px 10px', fontSize: '12px', fontWeight: 600, color: '#dc2626', backgroundColor: '#fef2f2', border: '1px solid #fecaca', borderRadius: '6px', cursor: 'pointer' }}
                  >
                    ⛔ Deactivate
                  </button>
                );
              })()}
            </div>
              );
            })()}
          </div>
          {expandedUserId === u.id && (
            <div style={{ paddingTop: '10px', borderTop: '1px dashed #e2e8f0', display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {ALL_MODULES.map((m) => {
                const activeRole = selectedRoles[u.id] || u.role || 'Sales User';
                const rUpper = String(activeRole || '').trim().toUpperCase().replace(/\s+/g, '_');
                const isTargetAdmin = rUpper === 'ADMIN';
                const byRole = isRoleDefault(activeRole, m);
                const checked = isModuleChecked(u, m);
                const isLocked = isTargetAdmin || m.adminOnly;
                return (
                  <label
                    key={m.key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      fontSize: '12px',
                      padding: '4px 10px',
                      borderRadius: '6px',
                      border: `1px solid ${checked ? (byRole ? '#10b981' : '#2563eb') : '#cbd5e1'}`,
                      backgroundColor: checked ? (byRole ? '#ecfdf5' : '#eff6ff') : '#fff',
                      color: checked ? (byRole ? '#065f46' : '#1e40af') : '#64748b',
                      cursor: isLocked ? 'default' : 'pointer',
                      opacity: isLocked && !checked ? 0.55 : 1,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={isLocked}
                      onChange={() => !isLocked && togglePerm(u, m)}
                    />
                    {m.label}
                    {byRole && checked && <span style={{ fontSize: '10px', fontWeight: 600, opacity: 0.75 }}>(Role)</span>}
                    {byRole && !checked && <span style={{ fontSize: '10px', fontWeight: 600, color: '#dc2626' }}>(Revoked)</span>}
                  </label>
                );
              })}
            </div>
          )}
          </div>
        ))}
      </div>

      {/* Inactive / Deactivated Users (Separate Audit-Safe Section) */}
      {pendingUsers.filter((u) => (u as any).is_active === false).length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '12px', padding: '16px', backgroundColor: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ fontSize: '14px', fontWeight: 700, color: '#475569' }}>
              ⛔ Inactive / Deactivated Users ({pendingUsers.filter((u) => (u as any).is_active === false).length})
            </div>
            <span style={{ fontSize: '11px', color: '#64748b' }}>
              Login locked • Password auto-rotated • All permissions removed • Past vouchers preserved
            </span>
          </div>
          {pendingUsers.filter((u) => (u as any).is_active === false).map((u) => (
            <div
              key={u.id}
              style={{
                backgroundColor: '#ffffff',
                border: '1px solid #e2e8f0',
                borderRadius: '10px',
                padding: '12px 18px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '14px',
                flexWrap: 'wrap',
                opacity: 0.88,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '36px', height: '36px', borderRadius: '50%', backgroundColor: '#94a3b8', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: '13px' }}>
                  {u.username.substring(0, 2).toUpperCase()}
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontSize: '14px', fontWeight: 700, color: '#334155' }}>
                      {u.first_name ? `${u.first_name} ${u.last_name}` : u.username}
                    </span>
                    <span style={{ fontSize: '10px', fontWeight: 700, color: '#dc2626', backgroundColor: '#fef2f2', border: '1px solid #fecaca', padding: '1px 7px', borderRadius: '999px' }}>
                      INACTIVE • 0 PERMISSIONS
                    </span>
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                    <strong>ID: {u.username}</strong> • Role: {u.role} • 📞 {u.phone || 'No phone'} • ✉️ {u.email || 'No email'}
                  </div>
                </div>
              </div>

              {(() => {
                let caller: any = {};
                try { caller = JSON.parse(localStorage.getItem('user') || '{}'); } catch {}
                const cRole = String(caller?.role || '').trim().toUpperCase();
                const isCallerSuper = Boolean(caller?.is_superuser || caller?.is_staff || cRole === 'ADMIN' || cRole === 'SUPERADMIN' || cRole === 'OWNER' || !cRole);
                if (!isCallerSuper) return null;
                return (
                  <button
                    type="button"
                    onClick={async () => {
                      const newPw = window.prompt(`Re-Activate user "${u.username}". Enter a new temporary password (min 4 chars):`, makeTempPassword());
                      if (!newPw || newPw.trim().length < 4) return;
                      try {
                        const res = await fetch(`${API_BASE}/accounts/users/${u.id}/reactivate/`, {
                          method: 'POST',
                          headers: authHeaders(),
                          body: JSON.stringify({ action: 'reactivate', new_password: newPw.trim() }),
                        });
                        const d = await res.json().catch(() => ({}));
                        if (!res.ok) {
                          alert(d?.error || 'Failed to re-activate user.');
                          return;
                        }
                        alert(`${d?.message || 'User re-activated!'}
Temporary Password: ${newPw.trim()}`);
                        void fetchPendingUsers();
                      } catch {
                        alert('Network error while re-activating user.');
                      }
                    }}
                    style={{ padding: '6px 12px', fontSize: '12px', fontWeight: 600, color: '#047857', backgroundColor: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '6px', cursor: 'pointer' }}
                  >
                    ♻️ Re-Activate
                  </button>
                );
              })()}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
