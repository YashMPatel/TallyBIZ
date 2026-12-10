import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Download, Share2, Copy, Check, Smartphone, Monitor, X } from 'lucide-react';

interface InstallShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  deferredPrompt: any;
  onTriggerInstall: () => Promise<void>;
}

export function InstallShareModal({
  isOpen,
  onClose,
  deferredPrompt,
  onTriggerInstall,
}: InstallShareModalProps) {
  const [shareUrl, setShareUrl] = useState<string>(() =>
    typeof window !== 'undefined' ? window.location.origin : ''
  );
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen || !shareUrl.trim()) return;
    QRCode.toDataURL(shareUrl.trim(), {
      width: 210,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [isOpen, shareUrl]);

  if (!isOpen) return null;

  const isLocalhost =
    shareUrl.includes('localhost') || shareUrl.includes('127.0.0.1');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl.trim());
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  };

  const handleWhatsAppShare = () => {
    const msg = `TallyBIZ ERP App Install & Login Link:\n${shareUrl.trim()}\n\n• Android/Windows: Open link & tap "Install App"\n• iPhone/iPad (Safari): Tap Share → "Add to Home Screen"`;
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 10002,
        padding: '16px',
      }}
    >
      <div
        style={{
          background: '#ffffff',
          borderRadius: '14px',
          width: '440px',
          maxWidth: '95vw',
          padding: '22px',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35)',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '14px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Download size={18} color="#0284c7" />
            <h3 style={{ margin: 0, fontSize: '17px', color: '#0f172a' }}>
              Install & Share TallyBIZ App
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              color: '#64748b',
              padding: '4px',
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Direct Install Section */}
        <div
          style={{
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: '10px',
            padding: '12px 14px',
            marginBottom: '14px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
            <div>
              <div style={{ fontSize: '13px', fontWeight: 700, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Monitor size={14} color="#0284c7" /> Windows / Mac / Android
              </div>
              <div style={{ fontSize: '11.5px', color: '#475569', marginTop: '2px' }}>
                {deferredPrompt
                  ? 'Ready for 1-click desktop/mobile installation.'
                  : 'Click Install icon in browser address bar (or Menu → Install TallyBIZ).'}
              </div>
            </div>
            {deferredPrompt && (
              <button
                type="button"
                onClick={() => void onTriggerInstall()}
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px',
                  border: 'none',
                  background: '#0284c7',
                  color: '#fff',
                  fontWeight: 600,
                  fontSize: '12.5px',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                Install Now
              </button>
            )}
          </div>

          <div
            style={{
              marginTop: '10px',
              paddingTop: '10px',
              borderTop: '1px dashed #cbd5e1',
              fontSize: '11.5px',
              color: '#334155',
              display: 'flex',
              alignItems: 'flex-start',
              gap: '6px',
            }}
          >
            <Smartphone size={14} color="#0284c7" style={{ marginTop: '2px', flexShrink: 0 }} />
            <div>
              <strong>iPhone / iPad (iOS):</strong> Open in <strong>Safari</strong> → tap{' '}
              <strong>Share (□↑)</strong> → select <strong>"Add to Home Screen"</strong>.
            </div>
          </div>
        </div>

        {/* QR Code & Share Link */}
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: '12px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
            Scan QR or Share App Link with Team
          </div>

          {qrDataUrl && (
            <div
              style={{
                display: 'inline-block',
                padding: '8px',
                background: '#fff',
                border: '1px solid #e2e8f0',
                borderRadius: '10px',
                marginBottom: '10px',
              }}
            >
              <img src={qrDataUrl} alt="TallyBIZ App QR" style={{ display: 'block', width: '170px', height: '170px' }} />
            </div>
          )}

          <div style={{ display: 'flex', gap: '6px', marginBottom: '8px' }}>
            <input
              type="text"
              value={shareUrl}
              onChange={(e) => setShareUrl(e.target.value)}
              placeholder="Enter App URL (e.g. https://yourdomain.com or http://192.168.1.x:4173)"
              style={{
                flex: 1,
                padding: '8px 10px',
                borderRadius: '7px',
                border: '1px solid #cbd5e1',
                fontSize: '12px',
              }}
            />
            <button
              type="button"
              onClick={() => void handleCopy()}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                padding: '8px 12px',
                borderRadius: '7px',
                border: '1px solid #cbd5e1',
                background: '#f8fafc',
                color: '#0f172a',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {copied ? <Check size={14} color="#16a34a" /> : <Copy size={14} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>

          {isLocalhost && (
            <div
              style={{
                fontSize: '11px',
                color: '#b45309',
                background: '#fffbeb',
                border: '1px solid #fde68a',
                borderRadius: '6px',
                padding: '6px 8px',
                marginBottom: '10px',
                textAlign: 'left',
              }}
            >
              Tip: <code>localhost</code> works only on this PC. To share on mobile/office PC, paste your LAN IP (e.g. <code>http://192.168.1.x:4173</code>) or live HTTPS domain above before sharing.
            </div>
          )}

          <button
            type="button"
            onClick={handleWhatsAppShare}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              padding: '10px 14px',
              borderRadius: '8px',
              border: 'none',
              background: '#16a34a',
              color: '#ffffff',
              fontWeight: 600,
              fontSize: '13px',
              cursor: 'pointer',
            }}
          >
            <Share2 size={15} /> Share App Link on WhatsApp
          </button>
        </div>
      </div>
    </div>
  );
}
