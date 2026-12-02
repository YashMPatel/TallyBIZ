import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { API_BASE } from '../utils/erpHelpers';

interface UserProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  lockedMode?: boolean;
  hasPendingProfile?: boolean;
  onRefreshStatus?: () => void;
  onLogout?: () => void;
}

export const UserProfileModal: React.FC<UserProfileModalProps> = ({
  isOpen,
  onClose,
  lockedMode = false,
  hasPendingProfile = false,
  onRefreshStatus,
  onLogout,
}) => {
  const { user } = useAuth();
  const u: any = user || {};

  const [activeTab, setActiveTab] = useState<'profile' | 'company' | 'password'>('profile');

  // Company & Invoice Branding States
  const [compId, setCompId] = useState<number | null>(null);
  const [compName, setCompName] = useState('');
  const [tagline, setTagline] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [compPhone, setCompPhone] = useState('');
  const [compEmail, setCompEmail] = useState('');
  const [compAddress, setCompAddress] = useState('');
  const [gstin, setGstin] = useState('');
  const [pan, setPan] = useState('');
  const [stateName, setStateName] = useState('Gujarat (24)');
  const [upiId, setUpiId] = useState('');
  const [bankName, setBankName] = useState('');
  const [bankBranch, setBankBranch] = useState('');
  const [bankAccName, setBankAccName] = useState('');
  const [bankAccNo, setBankAccNo] = useState('');
  const [bankIfsc, setBankIfsc] = useState('');
  const [logoDataUrl, setLogoDataUrl] = useState('');
  const [invoiceTerms, setInvoiceTerms] = useState('');
  const [compSaving, setCompSaving] = useState(false);
  const [compSavedMsg, setCompSavedMsg] = useState('');
  const [loading, setLoading] = useState(false);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [countryCode, setCountryCode] = useState('+91');
  const [phone, setPhone] = useState('');
  const [gender, setGender] = useState('OTHER');
  const [address, setAddress] = useState('');

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const getAuthHeader = (): Record<string, string> => {
    const headers: Record<string, string> = {};
    try {
      const rbacRaw = localStorage.getItem('rbac_user');
      if (rbacRaw) {
        const parsed = JSON.parse(rbacRaw);
        if (parsed?.id) headers['X-User-ID'] = String(parsed.id);
        if (parsed?.username) headers['X-Username'] = String(parsed.username);
        return headers;
      }
    } catch {}
    const token = localStorage.getItem('access_token') || localStorage.getItem('token');
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  };

  const loadProfile = async () => {
    try {
      const res = await fetch(`${API_BASE}/org/profile/`, {
        headers: { ...getAuthHeader() },
      });
      if (res.ok) {
        const data = await res.json();
        const prof = data.profile || {};
        setFirstName(data.first_name ?? u.first_name ?? '');
        setLastName(data.last_name ?? u.last_name ?? '');
        setEmail(data.email ?? u.email ?? '');
        const rawPh = String(data.phone ?? prof.phone ?? '').trim();
        const digitsOnly = rawPh.replace(/\D/g, '');
        if (rawPh.startsWith('+1') || (digitsOnly.length === 11 && digitsOnly.startsWith('1'))) {
          setCountryCode('+1');
          setPhone(digitsOnly.slice(-10));
        } else if (rawPh.startsWith('+971')) {
          setCountryCode('+971');
          setPhone(digitsOnly.slice(-9));
        } else if (rawPh.startsWith('+44')) {
          setCountryCode('+44');
          setPhone(digitsOnly.slice(-10));
        } else if (rawPh.startsWith('+61')) {
          setCountryCode('+61');
          setPhone(digitsOnly.slice(-9));
        } else {
          setCountryCode('+91');
          setPhone(digitsOnly.slice(-10));
        }
        setGender(data.gender ?? prof.gender ?? 'OTHER');
        setAddress(data.address ?? prof.address ?? '');
      } else {
        setFirstName(u.first_name || u.username || '');
        setLastName(u.last_name || '');
        setEmail(u.email || '');
      }
    } catch {
      setFirstName(u.first_name || u.username || '');
      setLastName(u.last_name || '');
      setEmail(u.email || '');
    }
  };

  const loadCompanyBranding = async () => {
    setCompSavedMsg('');
    let cid = localStorage.getItem('active_company_id') || '';
    try {
      const stored = JSON.parse(localStorage.getItem('active_company') || '{}');
      if (!cid && stored?.id) cid = String(stored.id);
      if (stored?.id) setCompId(Number(stored.id));
      if (stored?.name) setCompName(stored.name);
      if (stored?.address) setCompAddress(stored.address);
      if (stored?.gstin) setGstin(stored.gstin);
      if (stored?.state) setStateName(stored.state);
    } catch {}
    try {
      const q = cid ? `?company_id=${cid}` : '';
      const res = await fetch(`${API_BASE}/accounts/company-branding/${q}`, {
        headers: { ...getAuthHeader() },
      });
      if (res.ok) {
        const d = await res.json();
        setCompId(d.id ?? (cid ? Number(cid) : null));
        setCompName(d.name || '');
        setTagline(d.tagline || '');
        setContactPerson(d.contact_person || '');
        setCompPhone(d.phone || '');
        setCompEmail(d.email || '');
        setCompAddress(d.address || '');
        setGstin(d.gstin || '');
        setPan(d.pan || '');
        setStateName(d.state || 'Gujarat (24)');
        setUpiId(d.upi_id || '');
        setBankName(d.bank_name || '');
        setBankBranch(d.bank_branch || '');
        setBankAccName(d.bank_account_name || d.name || '');
        setBankAccNo(d.bank_account_no || '');
        setBankIfsc(d.bank_ifsc || '');
        setLogoDataUrl(d.logo_data_url || '');
        setInvoiceTerms(d.invoice_terms || '');
      }
    } catch {}
  };

  useEffect(() => {
    if (isOpen) {
      setActiveTab('profile');
      void loadProfile();
      void loadCompanyBranding();
    }
  }, [isOpen]);

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 220;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          setLogoDataUrl(canvas.toDataURL('image/png'));
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  };

  const handleSaveCompanyBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    setCompSaving(true);
    setCompSavedMsg('');
    try {
      const cid = compId || localStorage.getItem('active_company_id') || '';
      const q = cid ? `?company_id=${cid}` : '';
      const res = await fetch(`${API_BASE}/accounts/company-branding/${q}`, {
        method: 'PUT',
        headers: {
          ...getAuthHeader(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: compName,
          tagline,
          contact_person: contactPerson,
          phone: compPhone,
          email: compEmail,
          address: compAddress,
          gstin,
          pan,
          state: stateName,
          upi_id: upiId,
          bank_name: bankName,
          bank_branch: bankBranch,
          bank_account_name: bankAccName,
          bank_account_no: bankAccNo,
          bank_ifsc: bankIfsc,
          logo_data_url: logoDataUrl,
          invoice_terms: invoiceTerms,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save company branding');
      try {
        const prevComp = JSON.parse(localStorage.getItem('active_company') || '{}');
        const merged = { ...prevComp, ...data };
        localStorage.setItem('active_company', JSON.stringify(merged));
        window.dispatchEvent(new CustomEvent('company-branding-updated', { detail: merged }));
      } catch {}
      setCompSavedMsg('Company Logo, Contact, Bank & UPI QR settings saved! All invoices will use these defaults.');
    } catch (err: any) {
      alert(err.message || 'Failed to save branding');
    } finally {
      setCompSaving(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanDigits = phone.replace(/\D/g, '');
    if (!cleanDigits || cleanDigits.length !== 10) {
      alert('Please enter a valid 10-digit mobile number.');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/org/profile/`, {
        method: 'PUT',
        headers: {
          ...getAuthHeader(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          first_name: firstName,
          last_name: lastName,
          email,
          phone: phone ? `${countryCode} ${phone}` : '',
          gender,
          address,
        }),
      });
      if (res.ok) {
        const resData = await res.json().catch(() => ({}));
        if (resData.pending_approval) {
          alert(resData.message || 'Profile changes submitted for Admin approval. You can start working once approved.');
          if (onRefreshStatus) onRefreshStatus();
          if (!lockedMode) onClose();
          return;
        }
        try {
          const rbacRaw = localStorage.getItem('rbac_user');
          if (rbacRaw) {
            const parsed = JSON.parse(rbacRaw);
            parsed.first_name = firstName;
            parsed.last_name = lastName;
            parsed.email = email;
            parsed.phone = phone;
            parsed.gender = gender;
            parsed.address = address;
            localStorage.setItem('rbac_user', JSON.stringify(parsed));
          }
        } catch {}
        alert('Profile details updated successfully.');
        onClose();
      } else {
        const err = await res.json().catch(() => ({}));
        alert(err.detail || err.error || 'Could not update profile.');
      }
    } catch (err: any) {
      alert('Server connection error: ' + (err.message || ''));
    } finally {
      setLoading(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      alert('New password and confirm password do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/org/change-password/`, {
        method: 'POST',
        headers: {
          ...getAuthHeader(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          old_password: oldPassword,
          new_password: newPassword,
        }),
      });
      if (res.ok) {
        alert('Password changed successfully.');
        setOldPassword('');
        setNewPassword('');
        setConfirmPassword('');
        onClose();
      } else {
        const err = await res.json().catch(() => ({}));
        alert(err.detail || err.error || 'Failed to change password.');
      }
    } catch (err: any) {
      alert('Server connection error: ' + (err.message || ''));
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  let rbacData: any = {};
  try {
    rbacData = JSON.parse(localStorage.getItem('rbac_user') || '{}');
  } catch {}

  let activeCompanyName = 'TallyBIZ Pvt Ltd';
  try {
    const comp = JSON.parse(localStorage.getItem('active_company') || '{}');
    if (comp?.name) activeCompanyName = comp.name;
  } catch {}

  const roleRaw = (u.role || rbacData?.role || 'Sales User').toString();
  const roleLower = roleRaw.toLowerCase();
  const isAdminOrManager =
    roleLower.includes('admin') ||
    roleLower.includes('manager') ||
      roleLower.includes('headoffice') ||
      roleLower.includes('head office') ||
    roleLower.includes('owner') ||
    Boolean(u.is_superuser);

  const actionPermissions = [
    {
      label: 'Create Sales Invoices & Notes',
      allowed: rbacData?.can_create_invoice ?? true,
      note: isAdminOrManager ? 'Direct creation' : 'Saved as Draft for approval',
    },
    {
      label: 'Approve / Reject Vouchers',
      allowed: rbacData?.can_approve_invoice ?? isAdminOrManager,
      note: isAdminOrManager ? 'Posts Stock & GL entries' : 'Manager / Admin only',
    },
    {
      label: 'Delete Records & Vouchers',
      allowed: rbacData?.can_delete_records ?? isAdminOrManager,
      note: isAdminOrManager ? 'Full delete access' : 'Locked for Sales User',
    },
    {
      label: 'View Financial & GST Reports',
      allowed: rbacData?.can_view_reports ?? isAdminOrManager,
      note: isAdminOrManager ? 'GL, P&L, Balance Sheet, GSTR' : 'Restricted',
    },
  ];

  const allModules = [
    { name: 'Selling (Invoices)', salesAllowed: true },
    { name: 'Customers', salesAllowed: true },
    { name: 'Credit & Debit Notes', salesAllowed: true },
    { name: 'Stock (Items)', salesAllowed: true },
    { name: 'Approvals Hub', salesAllowed: false },
    { name: 'Buying (Bills)', salesAllowed: false },
    { name: 'Suppliers', salesAllowed: false },
    { name: 'Payments', salesAllowed: false },
    { name: 'Stock Movement Ledger', salesAllowed: false },
    { name: 'General Ledger', salesAllowed: false },
    { name: 'Profit & Loss / Balance Sheet', salesAllowed: false },
    { name: 'GST Returns (GSTR 1/3B)', salesAllowed: false },
    { name: 'Users & Permissions', salesAllowed: false },
  ];

  const displayName =
    [firstName, lastName].filter(Boolean).join(' ') ||
    u.username ||
    'User';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.6)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        zIndex: 9999,
        padding: '16px',
      }}
    >
      <div
        style={{
          background: '#fff',
          borderRadius: '12px',
          width: '740px',
          maxWidth: '96vw',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)',
        }}
      >
        <div
          style={{
            padding: '14px 20px',
            background: '#0f172a',
            color: '#fff',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: '16px', fontWeight: '700' }}>
              User Profile &amp; Permissions
            </h2>
            <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '2px' }}>
              Account details, assigned role, and module access rights
            </div>
          </div>
          <button
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#fff',
              fontSize: '22px',
              cursor: 'pointer',
              lineHeight: 1,
            }}
          >
            &times;
          </button>
        </div>

        <div
          style={{
            padding: '14px 20px',
            background: '#f8fafc',
            borderBottom: '1px solid #e2e8f0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '42px',
                height: '42px',
                borderRadius: '50%',
                background: isAdminOrManager ? '#0284c7' : '#10b981',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: '700',
                fontSize: '17px',
              }}
            >
              {(displayName[0] || 'U').toUpperCase()}
            </div>
            <div>
              <div style={{ fontSize: '15px', fontWeight: '700', color: '#0f172a' }}>
                {displayName}
              </div>
              <div style={{ fontSize: '12px', color: '#64748b' }}>
                @{u.username || 'user'} &bull; {activeCompanyName}
              </div>
            </div>
          </div>
          <span
            style={{
              padding: '4px 10px',
              borderRadius: '999px',
              fontSize: '11px',
              fontWeight: '700',
              background: isAdminOrManager ? '#e0f2fe' : '#fef3c7',
              color: isAdminOrManager ? '#0369a1' : '#92400e',
              border: `1px solid ${isAdminOrManager ? '#bae6fd' : '#fde68a'}`,
            }}
          >
            Role: {roleRaw}
          </span>
        </div>

        <div
          style={{
            display: 'flex',
            borderBottom: '1px solid #e2e8f0',
            background: '#fff',
            padding: '0 20px',
            gap: '16px',
          }}
        >
          <button
            type="button"
            onClick={() => setActiveTab('profile')}
            style={{
              padding: '10px 4px',
              border: 'none',
              borderBottom: activeTab === 'profile' ? '2px solid #0284c7' : '2px solid transparent',
              background: 'transparent',
              color: activeTab === 'profile' ? '#0284c7' : '#64748b',
              fontWeight: '700',
              fontSize: '12px',
              cursor: 'pointer',
            }}
          >
            Profile &amp; Permissions
          </button>
          {(u.is_superuser || u.is_staff || String(u.role || '').trim().toUpperCase() === 'ADMIN' || String(u.role || '').trim().toUpperCase() === 'SUPERADMIN') && (
          <button
            type="button"
            onClick={() => setActiveTab('company')}
            style={{
              padding: '10px 4px',
              border: 'none',
              borderBottom: activeTab === 'company' ? '2px solid #0284c7' : '2px solid transparent',
              background: 'transparent',
              color: activeTab === 'company' ? '#0284c7' : '#64748b',
              fontWeight: '700',
              fontSize: '12px',
              cursor: 'pointer',
            }}
          >
            Company &amp; Invoice Branding (Logo / UPI QR)
          </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('password')}
            style={{
              padding: '10px 4px',
              border: 'none',
              borderBottom: activeTab === 'password' ? '2px solid #0284c7' : '2px solid transparent',
              background: 'transparent',
              color: activeTab === 'password' ? '#0284c7' : '#64748b',
              fontWeight: '700',
              fontSize: '12px',
              cursor: 'pointer',
            }}
          >
            Change Password
          </button>
        </div>

        <div style={{ padding: '18px 20px', overflowY: 'auto', flex: 1 }}>
          {lockedMode && (
            <div style={{
              marginBottom: '16px',
              padding: '12px 16px',
              borderRadius: '8px',
              background: hasPendingProfile ? '#eff6ff' : '#fffbeb',
              border: `1px solid ${hasPendingProfile ? '#93c5fd' : '#fcd34d'}`,
              color: hasPendingProfile ? '#1e3a8a' : '#92400e',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '10px',
            }}>
              <div style={{ fontSize: '12.5px', lineHeight: 1.5 }}>
                <strong>{hasPendingProfile ? '⏳ Awaiting Admin Approval:' : '🔒 Profile Verification Required:'}</strong>{' '}
                {hasPendingProfile
                  ? 'Your profile changes have been submitted. Please wait for the Admin to approve your profile before you can access the dashboard and start working.'
                  : 'Please complete your profile details and update your password below. Once the Admin approves your profile, your dashboard and workspace will be unlocked.'}
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                {onRefreshStatus && (
                  <button type="button" onClick={onRefreshStatus} style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid #0284c7', background: '#0284c7', color: '#fff', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer' }}>
                    🔄 Check Approval Status
                  </button>
                )}
                {onLogout && (
                  <button type="button" onClick={onLogout} style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#fff', color: '#334155', fontSize: '11.5px', fontWeight: 600, cursor: 'pointer' }}>
                    Logout
                  </button>
                )}
              </div>
            </div>
          )}
          {activeTab === 'profile' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
              <div
                style={{
                  border: '1px solid #e2e8f0',
                  borderRadius: '8px',
                  padding: '14px',
                  background: '#f8fafc',
                }}
              >
                <div
                  style={{
                    fontSize: '12px',
                    fontWeight: '700',
                    color: '#0f172a',
                    marginBottom: '10px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <span>Assigned Permissions &amp; Access Control</span>
                  <span style={{ fontSize: '11px', color: '#64748b', fontWeight: '500' }}>
                    {isAdminOrManager ? 'Full Enterprise Access' : 'Maker Role (Restricted)'}
                  </span>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))',
                    gap: '8px',
                    marginBottom: '12px',
                  }}
                >
                  {actionPermissions.map((perm) => (
                    <div
                      key={perm.label}
                      style={{
                        background: '#fff',
                        border: `1px solid ${perm.allowed ? '#bbf7d0' : '#fecaca'}`,
                        borderRadius: '6px',
                        padding: '8px 10px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '12px', fontWeight: '600', color: '#1e293b' }}>
                          {perm.label}
                        </div>
                        <div style={{ fontSize: '10px', color: '#64748b' }}>{perm.note}</div>
                      </div>
                      <span
                        style={{
                          fontSize: '11px',
                          fontWeight: '700',
                          padding: '2px 8px',
                          borderRadius: '4px',
                          background: perm.allowed ? '#dcfce7' : '#fee2e2',
                          color: perm.allowed ? '#15803d' : '#b91c1c',
                        }}
                      >
                        {perm.allowed ? 'Allowed' : 'Restricted'}
                      </span>
                    </div>
                  ))}
                </div>

                <div style={{ fontSize: '11px', fontWeight: '700', color: '#475569', marginBottom: '6px' }}>
                  Module Access ({allModules.filter((m) => isAdminOrManager || m.salesAllowed).length} of {allModules.length} modules):
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {allModules.map((mod) => {
                    const hasAccess = isAdminOrManager || mod.salesAllowed;
                    return (
                      <span
                        key={mod.name}
                        style={{
                          fontSize: '11px',
                          padding: '3px 8px',
                          borderRadius: '5px',
                          fontWeight: '600',
                          background: hasAccess ? '#ecfdf5' : '#f1f5f9',
                          color: hasAccess ? '#047857' : '#94a3b8',
                          border: `1px solid ${hasAccess ? '#a7f3d0' : '#e2e8f0'}`,
                          textDecoration: hasAccess ? 'none' : 'line-through',
                        }}
                      >
                        {hasAccess ? '✓ ' : '✕ '}
                        {mod.name}
                      </span>
                    );
                  })}
                </div>

                {!isAdminOrManager && (
                  <div
                    style={{
                      marginTop: '10px',
                      padding: '8px 10px',
                      background: '#fffbeb',
                      border: '1px solid #fde68a',
                      borderRadius: '6px',
                      fontSize: '11px',
                      color: '#92400e',
                    }}
                  >
                    <strong>Compliance &amp; Workflow Rule:</strong> Invoices created under your account are saved in <strong>Draft</strong> status and require Manager/Admin approval before updating Stock or General Ledger. Customer Legal Name and GSTIN fields are locked.
                  </div>
                )}
              </div>

              <form onSubmit={handleSaveProfile} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ fontSize: '12px', fontWeight: '700', color: '#0f172a' }}>
                  Personal Information
                </div>

                <div style={{ display: 'flex', gap: '10px' }}>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>
                      First Name
                    </label>
                    <input
                      type="text"
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '8px',
                        border: '1px solid #cbd5e1',
                        borderRadius: '5px',
                        marginTop: '4px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>
                      Last Name
                    </label>
                    <input
                      type="text"
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '8px',
                        border: '1px solid #cbd5e1',
                        borderRadius: '5px',
                        marginTop: '4px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '10px' }}>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>
                      Username (Read-Only)
                    </label>
                    <input
                      type="text"
                      disabled
                      value={u.username || ''}
                      style={{
                        width: '100%',
                        padding: '8px',
                        border: '1px solid #e2e8f0',
                        borderRadius: '5px',
                        marginTop: '4px',
                        background: '#f1f5f9',
                        color: '#64748b',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>
                      Email Address
                    </label>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="user@company.com"
                      style={{
                        width: '100%',
                        padding: '8px',
                        border: '1px solid #cbd5e1',
                        borderRadius: '5px',
                        marginTop: '4px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '10px' }}>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>
                      Mobile Number (10 Digits) *
                    </label>
                    <div style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                      <select
                        value={countryCode}
                        onChange={(e) => setCountryCode(e.target.value)}
                        style={{
                          padding: '8px 6px',
                          border: '1px solid #cbd5e1',
                          borderRadius: '5px',
                          background: '#f8fafc',
                          fontWeight: '700',
                          fontSize: '12px',
                          color: '#0f172a',
                        }}
                      >
                        <option value="+91">🇮🇳 +91</option>
                        <option value="+1">🇨🇦/🇺🇸 +1</option>
                        <option value="+971">🇦🇪 +971</option>
                        <option value="+44">🇬🇧 +44</option>
                        <option value="+61">🇦🇺 +61</option>
                      </select>
                      <input
                        type="tel"
                        inputMode="numeric"
                        maxLength={10}
                        value={phone}
                        onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                        placeholder="10-digit mobile number"
                        style={{
                          flex: 1,
                          padding: '8px',
                          border: '1px solid #cbd5e1',
                          borderRadius: '5px',
                          boxSizing: 'border-box',
                        }}
                      />
                    </div>
                  </div>
                  <div style={{ flex: 1 }}>
                    <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>
                      Gender
                    </label>
                    <select
                      value={gender}
                      onChange={(e) => setGender(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '8px',
                        border: '1px solid #cbd5e1',
                        borderRadius: '5px',
                        marginTop: '4px',
                        boxSizing: 'border-box',
                      }}
                    >
                      <option value="MALE">Male</option>
                      <option value="FEMALE">Female</option>
                      <option value="OTHER">Other</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>
                    Address
                  </label>
                  <textarea
                    rows={2}
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="Residential or office address"
                    style={{
                      width: '100%',
                      padding: '8px',
                      border: '1px solid #cbd5e1',
                      borderRadius: '5px',
                      marginTop: '4px',
                      boxSizing: 'border-box',
                      fontFamily: 'inherit',
                    }}
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
                  <button
                    type="button"
                    onClick={onClose}
                    style={{
                      padding: '8px 16px',
                      background: '#e2e8f0',
                      color: '#334155',
                      border: 'none',
                      borderRadius: '5px',
                      cursor: 'pointer',
                      fontWeight: '600',
                    }}
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={loading}
                    style={{
                      padding: '8px 18px',
                      background: '#0284c7',
                      color: '#fff',
                      border: 'none',
                      borderRadius: '5px',
                      cursor: 'pointer',
                      fontWeight: '700',
                    }}
                  >
                    {loading ? 'Saving...' : 'Save Profile'}
                  </button>
                </div>
              </form>
            </div>
          ) : activeTab === 'company' ? (
            <form onSubmit={handleSaveCompanyBranding} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {compSavedMsg && (
                <div style={{ padding: '10px 12px', background: '#dcfce7', border: '1px solid #86efac', color: '#166534', borderRadius: '6px', fontSize: '12px', fontWeight: '600' }}>
                  ✓ {compSavedMsg}
                </div>
              )}

              {/* Logo & Monogram Preview Card */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '14px', padding: '12px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  {logoDataUrl ? (
                    <img
                      src={logoDataUrl}
                      alt="Company Logo"
                      style={{ width: '58px', height: '58px', objectFit: 'contain', borderRadius: '8px', background: '#fff', border: '1px solid #cbd5e1', padding: '4px' }}
                    />
                  ) : (
                    <div style={{ width: '58px', height: '58px', borderRadius: '8px', background: 'linear-gradient(135deg, #0284c7, #0f172a)', color: '#fff', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', fontWeight: '800', fontSize: '18px', letterSpacing: '1px' }}>
                      {(compName || 'TB').split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || 'TB'}
                      <span style={{ fontSize: '8px', fontWeight: '600', opacity: 0.85, marginTop: '2px' }}>LOGO</span>
                    </div>
                  )}
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: '700', color: '#0f172a' }}>
                      {logoDataUrl ? 'Custom Company Logo Active' : 'Auto Temporary Monogram Logo Active'}
                    </div>
                    <div style={{ fontSize: '11px', color: '#64748b' }}>
                      Appears on top-left of every Tax Invoice &amp; Proforma PDF
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <label style={{ padding: '6px 12px', background: '#0284c7', color: '#fff', borderRadius: '5px', fontSize: '11px', fontWeight: '700', cursor: 'pointer' }}>
                    Upload Logo
                    <input type="file" accept="image/*" onChange={handleLogoUpload} style={{ display: 'none' }} />
                  </label>
                  {logoDataUrl && (
                    <button
                      type="button"
                      onClick={() => setLogoDataUrl('')}
                      style={{ padding: '6px 10px', background: '#fee2e2', color: '#b91c1c', border: 'none', borderRadius: '5px', fontSize: '11px', fontWeight: '600', cursor: 'pointer' }}
                    >
                      Use Auto Monogram
                    </button>
                  )}
                </div>
              </div>

              {/* Identity & Contact Details */}
              <div style={{ fontSize: '12px', fontWeight: '700', color: '#0f172a', borderBottom: '1px solid #e2e8f0', paddingBottom: '4px' }}>
                1. Company Identity &amp; Contact Details (Printed on Invoice Header)
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>Company / Firm Name *</label>
                  <input type="text" required value={compName} onChange={(e) => setCompName(e.target.value)} style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>Business Tagline / Work Description</label>
                  <input type="text" value={tagline} onChange={(e) => setTagline(e.target.value)} placeholder="e.g. Precision Engineering & Industrial Supplies" style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>Proprietor / Contact Person Name</label>
                  <input type="text" value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} placeholder="e.g. Mr. Manish Patel" style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>Contact Phone Number</label>
                  <input type="text" value={compPhone} onChange={(e) => setCompPhone(e.target.value)} placeholder="e.g. +91 98255 30601" style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>Company Email Address</label>
                  <input type="email" value={compEmail} onChange={(e) => setCompEmail(e.target.value)} placeholder="e.g. billing@company.com" style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>State &amp; Code</label>
                  <input type="text" value={stateName} onChange={(e) => setStateName(e.target.value)} placeholder="Gujarat (24)" style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>GSTIN Number</label>
                  <input type="text" value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} placeholder="24ABCDE1234F1Z5" style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>PAN Number</label>
                  <input type="text" value={pan} onChange={(e) => setPan(e.target.value.toUpperCase())} placeholder="ABCDE1234F" style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
              </div>

              <div>
                <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>Registered Office / Factory Address</label>
                <textarea rows={2} value={compAddress} onChange={(e) => setCompAddress(e.target.value)} style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box', fontFamily: 'inherit' }} />
              </div>

              {/* Bank & UPI QR Code Details */}
              <div style={{ fontSize: '12px', fontWeight: '700', color: '#0f172a', borderBottom: '1px solid #e2e8f0', paddingBottom: '4px', marginTop: '4px' }}>
                2. Bank Payment Details &amp; Auto UPI QR Code
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#0369a1' }}>UPI ID (Auto-Generates QR Code on Invoice)</label>
                  <input type="text" value={upiId} onChange={(e) => setUpiId(e.target.value.trim())} placeholder="e.g. business@okaxis or 9825530601@upi" style={{ width: '100%', padding: '7px 8px', border: '1px solid #7dd3fc', background: '#f0f9ff', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>Bank Name</label>
                  <input type="text" value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="e.g. HDFC Bank / Kotak Mahindra Bank" style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>Account Holder Name</label>
                  <input type="text" value={bankAccName} onChange={(e) => setBankAccName(e.target.value)} placeholder="e.g. TallyBIZ Pvt Ltd" style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>Account Number</label>
                  <input type="text" value={bankAccNo} onChange={(e) => setBankAccNo(e.target.value)} placeholder="e.g. 50200012345678" style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>IFSC Code</label>
                  <input type="text" value={bankIfsc} onChange={(e) => setBankIfsc(e.target.value.toUpperCase())} placeholder="e.g. HDFC0000240" style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>Bank Branch &amp; Location</label>
                  <input type="text" value={bankBranch} onChange={(e) => setBankBranch(e.target.value)} placeholder="e.g. Vastral Branch, Ahmedabad" style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box' }} />
                </div>
              </div>

              <div>
                <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>Default Invoice Terms &amp; Conditions</label>
                <textarea rows={3} value={invoiceTerms} onChange={(e) => setInvoiceTerms(e.target.value)} style={{ width: '100%', padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '5px', marginTop: '3px', boxSizing: 'border-box', fontFamily: 'inherit', fontSize: '12px' }} />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
                <button type="button" onClick={onClose} style={{ padding: '8px 16px', background: '#e2e8f0', color: '#334155', border: 'none', borderRadius: '5px', cursor: 'pointer', fontWeight: '600' }}>
                  Close
                </button>
                <button type="submit" disabled={compSaving} style={{ padding: '8px 18px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '5px', cursor: 'pointer', fontWeight: '700' }}>
                  {compSaving ? 'Saving...' : 'Save Company & Invoice Settings'}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleChangePassword} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>
                  Current Password
                </label>
                <input
                  type="password"
                  required
                  value={oldPassword}
                  onChange={(e) => setOldPassword(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px',
                    border: '1px solid #cbd5e1',
                    borderRadius: '5px',
                    marginTop: '4px',
                    boxSizing: 'border-box',
                  }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>
                  New Password
                </label>
                <input
                  type="password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px',
                    border: '1px solid #cbd5e1',
                    borderRadius: '5px',
                    marginTop: '4px',
                    boxSizing: 'border-box',
                  }}
                />
              </div>
              <div>
                <label style={{ fontSize: '11px', fontWeight: '700', color: '#475569' }}>
                  Confirm New Password
                </label>
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px',
                    border: '1px solid #cbd5e1',
                    borderRadius: '5px',
                    marginTop: '4px',
                    boxSizing: 'border-box',
                  }}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
                <button
                  type="button"
                  onClick={onClose}
                  style={{
                    padding: '8px 16px',
                    background: '#e2e8f0',
                    color: '#334155',
                    border: 'none',
                    borderRadius: '5px',
                    cursor: 'pointer',
                    fontWeight: '600',
                  }}
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  style={{
                    padding: '8px 18px',
                    background: '#0284c7',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '5px',
                    cursor: 'pointer',
                    fontWeight: '700',
                  }}
                >
                  {loading ? 'Updating...' : 'Update Password'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

export default UserProfileModal;
