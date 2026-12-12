import React, { useEffect, useState } from 'react';
import { DownloadCloud, CheckCircle2, RefreshCw } from 'lucide-react';
import pkg from '../../package.json';
import localVersionMeta from '../../public/version.json';

interface RemoteVersionInfo {
  version: string;
  build?: string;
  appUrl?: string;
  releaseNotes?: string;
  downloadUrl?: string;
}

function compareSemver(remote: string, current: string): number {
  const rParts = remote.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const cParts = current.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(rParts.length, cParts.length);
  for (let i = 0; i < len; i++) {
    const r = rParts[i] || 0;
    const c = cParts[i] || 0;
    if (r > c) return 1;
    if (r < c) return -1;
  }
  return 0;
}

function isNewerBuildOrVersion(remote: RemoteVersionInfo, currentVersion: string, currentBuild: string): boolean {
  const cmp = compareSemver(remote.version, currentVersion);
  if (cmp > 0) return true;
  if (cmp < 0) return false;
  const rBuild = String(remote.build || '').trim();
  const cBuild = String(currentBuild || '').trim();
  return Boolean(rBuild && (!cBuild || rBuild > cBuild));
}

export const AppVersionBanner: React.FC<{ compact?: boolean; inline?: boolean }> = ({
  compact = false,
  inline = false,
}) => {
  const currentVersion = pkg.version || '1.1.0';
  const currentBuild = String((localVersionMeta as any)?.build || '');
  const [remoteInfo, setRemoteInfo] = useState<RemoteVersionInfo | null>(null);
  const [installing, setInstalling] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const checkUrl =
      typeof window !== 'undefined' && window.location.protocol === 'file:'
        ? `https://tallybiz.yantresh.com/version.json?t=${Date.now()}`
        : `./version.json?t=${Date.now()}`;

    fetch(checkUrl, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: RemoteVersionInfo | null) => {
        if (!active || !data?.version) return;
        if (isNewerBuildOrVersion(data, currentVersion, currentBuild)) {
          setRemoteInfo(data);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [currentVersion, currentBuild]);

  const isSameVersionLiveBuild = Boolean(
    remoteInfo && compareSemver(remoteInfo.version, currentVersion) === 0
  );

  const handleInstall = async () => {
    setInstalling(true);
    setStatusMsg(isSameVersionLiveBuild ? 'Syncing latest app update...' : 'Downloading latest update...');
    try {
      const desktopBridge = (window as any)?.tallyDesktop;
      const dlUrl =
        remoteInfo?.downloadUrl ||
        `https://tallybiz.yantresh.com/downloads/TallyBIZ-ERP-Setup-${remoteInfo?.version}.exe`;

      if (isSameVersionLiveBuild && desktopBridge?.syncLiveUpdate) {
        await desktopBridge.syncLiveUpdate(remoteInfo?.appUrl || 'https://tallybiz.yantresh.com/');
        setStatusMsg('Synced to latest update!');
      } else if (desktopBridge?.installUpdate) {
        await desktopBridge.installUpdate(dlUrl);
        setStatusMsg('Installer launched! Complete setup to finish updating.');
      } else {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
        window.location.reload();
      }
    } catch {
      setStatusMsg('Could not start auto-installer. Please check your internet connection.');
    } finally {
      setInstalling(false);
    }
  };

  if (inline) {
    if (remoteInfo) {
      return (
        <button
          type="button"
          disabled={installing}
          onClick={handleInstall}
          title={remoteInfo.releaseNotes || `Install latest version v${remoteInfo.version}`}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            background: 'linear-gradient(90deg, #f59e0b 0%, #d97706 100%)',
            color: '#ffffff',
            border: '1px solid #b45309',
            borderRadius: '999px',
            padding: '4px 12px',
            fontSize: '11.5px',
            fontWeight: 800,
            cursor: installing ? 'wait' : 'pointer',
            boxShadow: '0 2px 8px rgba(217, 119, 6, 0.35)',
          }}
        >
          <DownloadCloud size={13} />
          <span>
            {installing
              ? 'Downloading...'
              : `Update Available: v${remoteInfo.version} — Install Now`}
          </span>
        </button>
      );
    }

    return (
      <span
        title="Running latest TallyBIZ ERP release"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '5px',
          fontSize: '11.5px',
          fontWeight: 800,
          color: '#065f46',
          background: 'linear-gradient(90deg, #d1fae5 0%, #a7f3d0 100%)',
          border: '1px solid #34d399',
          padding: '3px 10px',
          borderRadius: '999px',
          boxShadow: '0 1px 4px rgba(16, 185, 129, 0.18)',
        }}
      >
        <CheckCircle2 size={13} style={{ color: '#059669' }} />
        <span>v{currentVersion} • Latest</span>
      </span>
    );
  }

  if (remoteInfo) {
    return (
      <div
        style={{
          background: 'linear-gradient(90deg, #fef3c7 0%, #fde68a 100%)',
          border: '1px solid #f59e0b',
          borderRadius: '9px',
          padding: compact ? '8px 14px' : '11px 16px',
          marginBottom: '14px',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          color: '#78350f',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <DownloadCloud size={20} style={{ color: '#d97706', flexShrink: 0 }} />
          <div>
            <div style={{ fontSize: '13px', fontWeight: 800 }}>
              Latest version v{remoteInfo.version} released! (Current: v{currentVersion})
            </div>
            <div style={{ fontSize: '11.5px', color: '#92400e' }}>
              {statusMsg ||
                remoteInfo.releaseNotes ||
                'You can install this update before starting your work.'}
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={installing}
          onClick={handleInstall}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            background: '#d97706',
            color: '#ffffff',
            border: 'none',
            borderRadius: '7px',
            padding: '7px 14px',
            fontSize: '12.5px',
            fontWeight: 800,
            cursor: installing ? 'wait' : 'pointer',
            boxShadow: '0 2px 6px rgba(180, 83, 9, 0.25)',
          }}
        >
          <RefreshCw size={14} />
          <span>{installing ? 'Preparing Update...' : 'Install Update Now'}</span>
        </button>
      </div>
    );
  }

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        fontSize: '11.5px',
        fontWeight: 800,
        color: '#065f46',
        background: '#d1fae5',
        border: '1px solid #34d399',
        padding: '4px 11px',
        borderRadius: '999px',
        marginBottom: compact ? '10px' : '12px',
      }}
    >
      <CheckCircle2 size={13} style={{ color: '#059669' }} />
      <span>App Version: v{currentVersion} (Latest)</span>
    </div>
  );
};
