import React, { useState, useEffect } from 'react';
import { InstallShareModal } from './InstallShareModal';
import { saveOfflineCredentials, verifyOfflineCredentials } from '../db/tallybizDb';
import { isNetworkFailure } from '../db/offlineSyncEngine';
import { useAuth } from '../context/AuthContext';
import { API_BASE } from '../utils/erpHelpers';

interface InviteInfo {
  valid: boolean;
  company_id: number;
  company_name: string;
  username: string;
  first_name: string;
  last_name: string;
  role: string;
}

const SignupModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  inviteToken: string;
  inviteInfo: InviteInfo | null;
  onSignedUp?: (username: string, autoApproved: boolean) => void;
}> = ({ isOpen, onClose, inviteToken, inviteInfo, onSignedUp }) => {
  const [formData, setFormData] = useState({
    company_name: '',
    currency: 'INR',
    username: '',
    email: '',
    password: '',
    confirm_password: '',
    first_name: '',
    last_name: '',
    country_code: '+91',
    phone: '',
    gender: 'MALE',
    address: '',
  });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (inviteInfo) {
      setFormData((prev) => ({
        ...prev,
        username: inviteInfo.username || prev.username,
        first_name: inviteInfo.first_name || prev.first_name,
        last_name: inviteInfo.last_name || prev.last_name,
      }));
    }
  }, [inviteInfo]);

  if (!isOpen) return null;

  const isInvited = Boolean(inviteToken && inviteInfo?.valid);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (formData.password.length < 4) {
      alert('Password must be at least 4 characters long.');
      return;
    }
    if (formData.password !== formData.confirm_password) {
      alert('Password and Confirm Password do not match!');
      return;
    }
    const cleanDigits = formData.phone.replace(/\D/g, '');
    if (cleanDigits.length !== 10) {
      alert('Please enter a valid 10-digit mobile number.');
      return;
    }
    setLoading(true);

    try {
      const formattedPhone = `${formData.country_code} ${cleanDigits}`;
      const { country_code: _cc, confirm_password: _cp, ...restForm } = formData;
      const payload = isInvited
        ? { ...restForm, phone: formattedPhone, invite_token: inviteToken }
        : { ...restForm, phone: formattedPhone };

      const res = await fetch(`${API_BASE}/org/signup/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      let data: any = null;
      const textData = await res.text();
      try {
        data = JSON.parse(textData);
      } catch {
        if (!res.ok) throw new Error(`Server Error (${res.status}): Please check server connection`);
        throw new Error('Invalid server response format');
      }

      if (res.ok) {
        alert(
          data.message ||
            (isInvited
              ? 'Registration successful! You can login once your account is approved by the admin.'
              : 'Company workspace created! You can sign in now.')
        );
        if (window.location.search.includes('invite=')) {
          window.history.replaceState({}, '', window.location.pathname);
        }
        if (onSignedUp) onSignedUp(formData.username, Boolean(data.auto_approved));
        onClose();
      } else {
        const errorMsg = Object.values(data).flat().join('\n') || 'Failed to submit signup request.';
        alert(errorMsg);
      }
    } catch {
      alert('Server connection error. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10000 }}>
      <div style={{ background: '#fff', borderRadius: '12px', width: '480px', maxWidth: '95vw', padding: '24px', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.3)', maxHeight: '92vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '18px', color: '#0f172a' }}>
              {isInvited ? 'Join Company via Staff Invite' : 'Create Your Own Company & Account'}
            </h3>
            <p style={{ margin: '3px 0 0 0', fontSize: '12px', color: '#64748b' }}>
              {isInvited
                ? 'Your registration will be sent to your Company Admin for role & module approval.'
                : 'Sets up an isolated company workspace for your business with instant Admin access.'}
            </p>
          </div>
          <button onClick={onClose} style={{ background: 'transparent', border: 'none', fontSize: '18px', cursor: 'pointer', color: '#64748b' }}>✕</button>
        </div>

        {isInvited && inviteInfo && (
          <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '10px 12px', marginBottom: '14px', fontSize: '12px', color: '#1e40af' }}>
            <div><strong>Invited Company:</strong> {inviteInfo.company_name}</div>
            <div style={{ marginTop: '2px' }}><strong>Assigned Role:</strong> {inviteInfo.role} (Requires Admin Approval)</div>
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {!isInvited && (
            <div style={{ display: 'flex', gap: '10px', background: '#f8fafc', padding: '10px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
              <div style={{ flex: 2 }}>
                <label style={{ fontSize: '11px', fontWeight: 'bold', color: '#0f172a' }}>Company / Business Name *</label>
                <input
                  required
                  type="text"
                  placeholder="e.g. Patel Industries Pvt Ltd"
                  value={formData.company_name}
                  onChange={(e) => setFormData({ ...formData, company_name: e.target.value })}
                  style={{ width: '100%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box', marginTop: '3px' }}
                />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ fontSize: '11px', fontWeight: 'bold', color: '#0f172a' }}>Currency *</label>
                <select
                  value={formData.currency}
                  onChange={(e) => setFormData({ ...formData, currency: e.target.value })}
                  style={{ width: '100%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box', marginTop: '3px', background: '#fff' }}
                >
                  <option value="INR">INR (₹)</option>
                  <option value="CAD">CAD ($)</option>
                  <option value="USD">USD ($)</option>
                </select>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: '10px' }}>
            <div style={{ flex: 1 }}>
              <label style={{ fontSize: '11px', fontWeight: 'bold', color: '#475569' }}>First Name *</label>
              <input required type="text" value={formData.first_name} onChange={(e) => setFormData({ ...formData, first_name: e.target.value })} style={{ width: '100%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box' }} />
            </div>
            <div style={{ flex: 1 }}>
              <label style={{ fontSize: '11px', fontWeight: 'bold', color: '#475569' }}>Last Name *</label>
              <input required type="text" value={formData.last_name} onChange={(e) => setFormData({ ...formData, last_name: e.target.value })} style={{ width: '100%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box' }} />
            </div>
          </div>

          <div>
            <label style={{ fontSize: '11px', fontWeight: 'bold', color: '#475569' }}>Username *</label>
            <input
              required
              type="text"
              readOnly={Boolean(isInvited && inviteInfo?.username)}
              value={formData.username}
              onChange={(e) => setFormData({ ...formData, username: e.target.value })}
              style={{
                width: '100%',
                padding: '8px',
                border: '1px solid #cbd5e1',
                borderRadius: '6px',
                boxSizing: 'border-box',
                background: isInvited && inviteInfo?.username ? '#f1f5f9' : '#fff',
              }}
            />
          </div>

          <div>
            <label style={{ fontSize: '11px', fontWeight: 'bold', color: '#475569' }}>Email *</label>
            <input required type="email" value={formData.email} onChange={(e) => setFormData({ ...formData, email: e.target.value })} style={{ width: '100%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box' }} />
          </div>

          <div style={{ display: 'flex', gap: '10px' }}>
            <div style={{ flex: 1 }}>
              <label style={{ fontSize: '11px', fontWeight: 'bold', color: '#475569' }}>Password *</label>
              <input required type="password" placeholder="Min 4 chars" value={formData.password} onChange={(e) => setFormData({ ...formData, password: e.target.value })} style={{ width: '100%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box' }} />
            </div>
            <div style={{ flex: 1 }}>
              <label style={{ fontSize: '11px', fontWeight: 'bold', color: '#475569' }}>Confirm Password *</label>
              <input
                required
                type="password"
                placeholder="Re-enter password"
                value={formData.confirm_password}
                onChange={(e) => setFormData({ ...formData, confirm_password: e.target.value })}
                style={{
                  width: '100%',
                  padding: '8px',
                  border: `1px solid ${formData.confirm_password && formData.password !== formData.confirm_password ? '#ef4444' : '#cbd5e1'}`,
                  borderRadius: '6px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', gap: '10px' }}>
            <div style={{ flex: 1.4 }}>
              <label style={{ fontSize: '11px', fontWeight: 'bold', color: '#475569' }}>Mobile Number (10 Digits) *</label>
              <div style={{ display: 'flex', gap: '4px' }}>
                <select
                  value={formData.country_code}
                  onChange={(e) => setFormData({ ...formData, country_code: e.target.value })}
                  style={{ width: '78px', padding: '8px 4px', border: '1px solid #cbd5e1', borderRadius: '6px', background: '#f8fafc', fontSize: '12px', fontWeight: 600 }}
                >
                  <option value="+91">IN +91</option>
                  <option value="+1">CA/US +1</option>
                  <option value="+971">AE +971</option>
                  <option value="+44">UK +44</option>
                  <option value="+61">AU +61</option>
                </select>
                <input
                  required
                  type="tel"
                  maxLength={10}
                  placeholder="9876543210"
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                  style={{ flex: 1, minWidth: 0, padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box' }}
                />
              </div>
            </div>
            <div style={{ flex: 1 }}>
              <label style={{ fontSize: '11px', fontWeight: 'bold', color: '#475569' }}>Gender</label>
              <select value={formData.gender} onChange={(e) => setFormData({ ...formData, gender: e.target.value })} style={{ width: '100%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box' }}>
                <option value="MALE">Male</option>
                <option value="FEMALE">Female</option>
                <option value="OTHER">Other</option>
              </select>
            </div>
          </div>

          <div>
            <label style={{ fontSize: '11px', fontWeight: 'bold', color: '#475569' }}>Address</label>
            <textarea rows={2} value={formData.address} onChange={(e) => setFormData({ ...formData, address: e.target.value })} style={{ width: '100%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box' }} />
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '10px' }}>
            <button type="button" onClick={onClose} style={{ padding: '8px 16px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', cursor: 'pointer' }}>Cancel</button>
            <button type="submit" disabled={loading} style={{ padding: '8px 20px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: 'bold' }}>
              {loading ? 'Submitting...' : isInvited ? 'Submit Staff Request' : 'Create Company & Sign Up'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export const Login: React.FC = () => {
  const { login } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [rememberCreds, setRememberCreds] = useState<boolean>(() => localStorage.getItem('remember_login_enabled') !== 'false');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showSignup, setShowSignup] = useState(false);
  const [showForgot, setShowForgot] = useState(false);
  const [forgotId, setForgotId] = useState('');
  const [forgotLoading, setForgotLoading] = useState(false);
  const [forgotResult, setForgotResult] = useState<{ ok: boolean; text: string; preview?: string } | null>(null);

  const [showInstallShare, setShowInstallShare] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);

  useEffect(() => {
    const handler = (e: any) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  const handleTriggerInstall = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    setDeferredPrompt(null);
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotId.trim()) return;
    setForgotLoading(true);
    setForgotResult(null);
    try {
      const res = await fetch(`${API_BASE}/org/forgot-password/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: forgotId.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setForgotResult({ ok: false, text: data?.error || 'Failed to reset password.' });
      } else {
        setForgotResult({
          ok: true,
          text: data?.message || 'Temporary password sent to your registered email.',
          preview: data?.temp_password_preview,
        });
      }
    } catch {
      setForgotResult({ ok: false, text: 'Server connection error. Please try again.' });
    } finally {
      setForgotLoading(false);
    }
  };
  const [inviteToken, setInviteToken] = useState('');
  const [inviteInfo, setInviteInfo] = useState<InviteInfo | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tok = (params.get('invite') || '').trim();
    if (tok) {
      setInviteToken(tok);
      fetch(`${API_BASE}/org/invite-info/?token=${encodeURIComponent(tok)}`)
        .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
        .then(({ ok, d }) => {
          if (ok && d?.valid) {
            setInviteInfo(d);
            setShowSignup(true);
          } else {
            setError(d?.error || 'This staff invite link is invalid or expired.');
          }
        })
        .catch(() => setError('Unable to verify staff invite link.'));
    }
  }, []);

  useEffect(() => {
    let active = true;
    if (!rememberCreds) return;
    const desktopBridge = (window as any)?.tallyDesktop;
    if (desktopBridge?.loadSavedCredentials) {
      desktopBridge.loadSavedCredentials()
        .then((creds: { username?: string; password?: string } | null) => {
          if (!active || !creds) return;
          if (creds.username) setUsername((prev) => prev || creds.username || '');
          if (creds.password) setPassword((prev) => prev || creds.password || '');
        })
        .catch(() => {});
    } else {
      const savedUser = localStorage.getItem('saved_login_username') || '';
      if (savedUser) setUsername((prev) => prev || savedUser);
    }
    return () => {
      active = false;
    };
  }, [rememberCreds]);

  const persistLoginPref = async (uName: string, pwd: string) => {
    try {
      localStorage.setItem('remember_login_enabled', rememberCreds ? 'true' : 'false');
      const desktopBridge = (window as any)?.tallyDesktop;
      if (rememberCreds) {
        localStorage.setItem('saved_login_username', uName);
        if (desktopBridge?.saveCredentials) {
          await desktopBridge.saveCredentials(uName, pwd);
        }
      } else {
        localStorage.removeItem('saved_login_username');
        if (desktopBridge?.clearSavedCredentials) {
          await desktopBridge.clearSavedCredentials();
        }
      }
    } catch {}
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMsg(null);
    setLoading(true);

    try {
      const response = await fetch(`${API_BASE}/accounts/auth/login/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });

      let data: any = null;
      const textData = await response.text();
      try {
        data = JSON.parse(textData);
      } catch {
        if (!response.ok) throw new Error(`Server Error (${response.status}): Please check server connection`);
        throw new Error('Invalid server response format');
      }

      if (!response.ok) {
        throw new Error(data.error || 'Login failed. Please check credentials.');
      }

      const accessTok = data.access || data.token || '';
      localStorage.setItem('access_token', accessTok);
      localStorage.setItem('token', accessTok);
      await saveOfflineCredentials(username, password, accessTok, data.user);
      await persistLoginPref(username, password);
      login(accessTok, data.user);
    } catch (err: any) {
      if (isNetworkFailure(err)) {
        const offlineAuth = await verifyOfflineCredentials(username, password);
        if (offlineAuth) {
          localStorage.setItem('access_token', offlineAuth.token);
          localStorage.setItem('token', offlineAuth.token);
          await persistLoginPref(username, password);
          login(offlineAuth.token, offlineAuth.user);
          return;
        }
        setError('Offline Mode: No cached login found for this user on this device. Connect to internet once to enable offline login.');
        return;
      }
      setError(err.message || 'Server error occurred');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      background: '#f8fafc',
      fontFamily: 'sans-serif',
      padding: '20px',
    }}>
      <div style={{ textAlign: 'center', marginBottom: '24px' }}>
        <div style={{
          width: '60px',
          height: '60px',
          background: 'linear-gradient(135deg, #0f172a 0%, #0284c7 100%)',
          color: '#ffffff',
          borderRadius: '10px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          margin: '0 auto 10px auto',
          border: '2px solid #0284c7',
          boxShadow: '0 6px 16px rgba(2, 132, 199, 0.25)',
        }}>
          <span style={{ fontSize: '21px', fontWeight: 900, letterSpacing: '-0.5px', lineHeight: 1 }}>
            T<span style={{ color: '#38bdf8' }}>B</span>
          </span>
          <span style={{ fontSize: '8px', fontWeight: 800, letterSpacing: '0.6px', marginTop: '3px', color: '#e0f2fe' }}>
            TALLYBIZ
          </span>
        </div>
        <h2 style={{ fontSize: '22px', fontWeight: 'bold', color: '#0f172a', margin: '0 0 6px 0' }}>Sign In</h2>
        <p style={{ fontSize: '13px', color: '#64748b', margin: 0 }}>Welcome! Please sign in to continue.</p>
      </div>

      <div style={{
        background: '#ffffff',
        width: '100%',
        maxWidth: '380px',
        padding: '32px',
        borderRadius: '16px',
        border: '1px solid #e2e8f0',
        boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.05)',
        boxSizing: 'border-box',
      }}>
        {error && (
          <div style={{
            background: '#fef2f2',
            border: '1px solid #fecaca',
            color: '#b91c1c',
            padding: '10px 14px',
            borderRadius: '8px',
            fontSize: '12px',
            fontWeight: '600',
            marginBottom: '16px',
          }}>
            {error}
          </div>
        )}
        {infoMsg && (
          <div style={{
            background: '#f0fdf4',
            border: '1px solid #bbf7d0',
            color: '#15803d',
            padding: '10px 14px',
            borderRadius: '8px',
            fontSize: '12px',
            fontWeight: '600',
            marginBottom: '16px',
          }}>
            {infoMsg}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div>
            <label style={{ display: 'block', fontSize: '12px', fontWeight: '600', color: '#475569', marginBottom: '6px', textTransform: 'uppercase' }}>
              Email or Username
            </label>
            <input
              type="text"
              name="username"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. user@example.com"
              style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '13px', background: '#f8fafc', boxSizing: 'border-box', outline: 'none' }}
            />
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
              <label style={{ fontSize: '12px', fontWeight: '600', color: '#475569', textTransform: 'uppercase' }}>
                Password
              </label>
              <button
                type="button"
                onClick={() => { setForgotId(username); setForgotResult(null); setShowForgot(true); }}
                style={{ background: 'none', border: 'none', color: '#0284c7', fontSize: '12px', fontWeight: 600, cursor: 'pointer', padding: 0 }}
              >
                Forgot Password?
              </button>
            </div>
            <div style={{ position: 'relative' }}>
              <input
                type={showPassword ? 'text' : 'password'}
                name="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                style={{ width: '100%', padding: '10px 44px 10px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '13px', background: '#f8fafc', boxSizing: 'border-box', outline: 'none' }}
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#64748b', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer', padding: '2px 4px' }}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', color: '#475569', cursor: 'pointer', userSelect: 'none' }}>
            <input
              type="checkbox"
              checked={rememberCreds}
              onChange={(e) => {
                const checked = e.target.checked;
                setRememberCreds(checked);
                localStorage.setItem('remember_login_enabled', checked ? 'true' : 'false');
                if (!checked) {
                  localStorage.removeItem('saved_login_username');
                  const desktopBridge = (window as any)?.tallyDesktop;
                  if (desktopBridge?.clearSavedCredentials) void desktopBridge.clearSavedCredentials();
                }
              }}
              style={{ width: '15px', height: '15px', cursor: 'pointer' }}
            />
            <span>Remember username &amp; password on this PC</span>
          </label>

          <button
            type="submit"
            disabled={loading}
            style={{
              width: '100%',
              padding: '12px',
              background: '#0f172a',
              color: '#ffffff',
              border: 'none',
              borderRadius: '8px',
              fontSize: '14px',
              fontWeight: '600',
              cursor: loading ? 'not-allowed' : 'pointer',
              marginTop: '6px',
              opacity: loading ? 0.7 : 1,
            }}
          >
            {loading ? 'Signing in...' : 'Continue'}
          </button>
        </form>

        <div style={{ marginTop: '20px', textAlign: 'center', borderTop: '1px solid #f1f5f9', paddingTop: '16px' }}>
          <span style={{ fontSize: '13px', color: '#64748b' }}>New business or team member? </span>
          <button
            type="button"
            onClick={() => {
              setInviteToken('');
              setInviteInfo(null);
              setShowSignup(true);
            }}
            style={{ background: 'transparent', border: 'none', color: '#0284c7', fontWeight: 'bold', fontSize: '13px', cursor: 'pointer', padding: 0 }}
          >
            Create Company / Sign Up
          </button>
        
          <div style={{ marginTop: '12px', paddingTop: '12px', borderTop: '1px solid #f1f5f9', textAlign: 'center' }}>
            <button
              type="button"
              onClick={() => setShowInstallShare(true)}
              style={{
                background: '#f0f9ff',
                border: '1px solid #bae6fd',
                color: '#0369a1',
                borderRadius: '8px',
                padding: '7px 14px',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              📲 Install App / Share Link (QR)
            </button>
          </div>
</div>
      </div>

      {showForgot && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10001 }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '400px', maxWidth: '92vw', padding: '24px', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.3)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
              <h3 style={{ margin: 0, fontSize: '17px', color: '#0f172a' }}>Forgot Password</h3>
              <button type="button" onClick={() => setShowForgot(false)} style={{ background: 'transparent', border: 'none', fontSize: '18px', cursor: 'pointer', color: '#64748b' }}>✕</button>
            </div>
            <p style={{ margin: '0 0 14px 0', fontSize: '12px', color: '#64748b', lineHeight: 1.5 }}>
              Enter your <strong>Username</strong> or <strong>Registered Email</strong>. A new temporary password will be emailed to active accounts only.
            </p>
            <form onSubmit={handleForgotSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <input
                type="text"
                required
                placeholder="Username or Registered Email"
                value={forgotId}
                onChange={(e) => setForgotId(e.target.value)}
                style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '13px', boxSizing: 'border-box' }}
              />
              {forgotResult && (
                <div style={{
                  padding: '10px 12px',
                  borderRadius: '8px',
                  fontSize: '12px',
                  background: forgotResult.ok ? '#f0fdf4' : '#fef2f2',
                  border: `1px solid ${forgotResult.ok ? '#bbf7d0' : '#fecaca'}`,
                  color: forgotResult.ok ? '#15803d' : '#b91c1c',
                }}>
                  <div>{forgotResult.text}</div>
                  {forgotResult.preview && (
                    <div style={{ marginTop: '6px', fontWeight: 700, fontFamily: 'monospace', fontSize: '13px' }}>
                      Temp Password: {forgotResult.preview}
                    </div>
                  )}
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
                <button type="button" onClick={() => setShowForgot(false)} style={{ padding: '8px 14px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px', cursor: 'pointer', fontSize: '13px' }}>Close</button>
                <button type="submit" disabled={forgotLoading} style={{ padding: '8px 16px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: 600, fontSize: '13px' }}>
                  {forgotLoading ? 'Sending...' : 'Send Temporary Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <InstallShareModal
        isOpen={showInstallShare}
        onClose={() => setShowInstallShare(false)}
        deferredPrompt={deferredPrompt}
        onTriggerInstall={handleTriggerInstall}
      />

      <SignupModal
        isOpen={showSignup}
        onClose={() => setShowSignup(false)}
        inviteToken={inviteToken}
        inviteInfo={inviteInfo}
        onSignedUp={(uName, autoApproved) => {
          setUsername(uName);
          if (autoApproved) {
            setInfoMsg('Company workspace created! Enter your password to sign in as Admin.');
          } else {
            setInfoMsg('Staff signup submitted! Sign in once your Admin approves your request.');
          }
        }}
      />
    </div>
  );
};
