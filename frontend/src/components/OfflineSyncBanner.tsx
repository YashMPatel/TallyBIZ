import { useEffect, useState, useCallback } from 'react';
import { WifiOff, CloudUpload, RefreshCw, AlertTriangle } from 'lucide-react';
import {
  getPendingVouchers,
  syncPendingVouchers,
  OFFLINE_QUEUE_EVENT,
} from '../db/offlineSyncEngine';
import type { OfflineVoucher } from '../db/tallybizDb';

interface OfflineSyncBannerProps {
  companyId?: number;
  userRole?: string;
  onSyncComplete: () => void;
}

export function OfflineSyncBanner({ companyId, userRole, onSyncComplete }: OfflineSyncBannerProps) {
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [queue, setQueue] = useState<OfflineVoucher[]>([]);
  const [syncing, setSyncing] = useState(false);

  const refreshQueue = useCallback(async () => {
    const items = await getPendingVouchers(companyId);
    setQueue(items);
  }, [companyId]);

  const triggerSync = useCallback(async () => {
    if (!navigator.onLine) return;
    setSyncing(true);
    try {
      const res = await syncPendingVouchers(companyId, userRole);
      await refreshQueue();
      if (res.synced > 0) {
        onSyncComplete();
      }
    } finally {
      setSyncing(false);
    }
  }, [companyId, userRole, refreshQueue, onSyncComplete]);

  useEffect(() => {
    void refreshQueue();
  }, [refreshQueue]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      void triggerSync();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    const handleQueueEvent = () => {
      void refreshQueue();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener(OFFLINE_QUEUE_EVENT, handleQueueEvent);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener(OFFLINE_QUEUE_EVENT, handleQueueEvent);
    };
  }, [refreshQueue, triggerSync]);

  if (isOnline && queue.length === 0) return null;

  const failedItems = queue.filter((q) => q.status === 'FAILED');

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '12px',
        padding: '10px 16px',
        borderRadius: '8px',
        background: !isOnline ? '#fffbeb' : failedItems.length > 0 ? '#fef2f2' : '#eff6ff',
        border: `1px solid ${!isOnline ? '#fcd34d' : failedItems.length > 0 ? '#fecaca' : '#bfdbfe'}`,
        color: !isOnline ? '#92400e' : failedItems.length > 0 ? '#991b1b' : '#1e40af',
        fontSize: '13px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
        {!isOnline ? (
          <WifiOff size={16} />
        ) : failedItems.length > 0 ? (
          <AlertTriangle size={16} />
        ) : (
          <CloudUpload size={16} />
        )}
        <div>
          <strong>
            {!isOnline
              ? 'Offline Mode'
              : failedItems.length > 0
              ? 'Sync Attention Needed'
              : 'Ready to Sync'}
          </strong>
          <span style={{ marginLeft: '8px' }}>
            {queue.length > 0
              ? `${queue.length} offline voucher${queue.length > 1 ? 's' : ''} queued in local storage.`
              : 'Working from cached master data. New vouchers will auto-sync when online.'}
          </span>
          {failedItems.length > 0 && failedItems[0].errorMessage && (
            <div style={{ fontSize: '12px', marginTop: '2px', opacity: 0.9 }}>
              Last error: {failedItems[0].errorMessage}
            </div>
          )}
        </div>
      </div>

      {isOnline && queue.length > 0 && (
        <button
          type="button"
          disabled={syncing}
          onClick={() => void triggerSync()}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            padding: '6px 14px',
            borderRadius: '6px',
            border: 'none',
            background: '#2563eb',
            color: '#ffffff',
            fontWeight: 600,
            cursor: syncing ? 'not-allowed' : 'pointer',
            opacity: syncing ? 0.75 : 1,
          }}
        >
          <RefreshCw size={13} />
          {syncing ? 'Syncing...' : `Sync ${queue.length} Now`}
        </button>
      )}
    </div>
  );
}
