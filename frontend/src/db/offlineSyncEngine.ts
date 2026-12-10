import { tallybizDb, type OfflineVoucher } from './tallybizDb';

export const OFFLINE_QUEUE_EVENT = 'tallybiz:offline-queue-changed';

function notifyQueueChanged() {
  window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_EVENT));
}

export function isNetworkFailure(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (err instanceof TypeError) return true; // fetch network failure
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed')
  );
}

export async function enqueueOfflineVoucher(input: {
  companyId: number;
  unitId?: string;
  voucherType: OfflineVoucher['voucherType'];
  endpoint: string;
  method: 'POST' | 'PUT';
  payload: any;
}): Promise<OfflineVoucher> {
  const localRef = `OFFLINE-${Date.now().toString().slice(-6)}`;
  const entry: OfflineVoucher = {
    localRef,
    companyId: input.companyId,
    unitId: input.unitId,
    voucherType: input.voucherType,
    endpoint: input.endpoint,
    method: input.method,
    payload: input.payload,
    status: 'PENDING',
    createdAt: Date.now(),
  };
  const id = await tallybizDb.offlineVouchers.add(entry);
  entry.id = id;
  notifyQueueChanged();
  return entry;
}

export async function getPendingVouchers(companyId?: number): Promise<OfflineVoucher[]> {
  const all = companyId
    ? await tallybizDb.offlineVouchers.where('companyId').equals(companyId).toArray()
    : await tallybizDb.offlineVouchers.toArray();
  return all.sort((a, b) => a.createdAt - b.createdAt);
}

let activeSyncPromise: Promise<{ synced: number; failed: number }> | null = null;

export async function syncPendingVouchers(
  companyId?: number,
  userRole?: string
): Promise<{ synced: number; failed: number }> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { synced: 0, failed: 0 };
  }
  if (activeSyncPromise) return activeSyncPromise;

  activeSyncPromise = (async () => {
    let synced = 0;
    let failed = 0;
    try {
      const queue = await getPendingVouchers(companyId);
      if (queue.length === 0) return { synced: 0, failed: 0 };

      const tok = localStorage.getItem('access_token');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(tok ? { Authorization: `Bearer ${tok}` } : {}),
        ...(userRole ? { 'X-User-Role': userRole } : {}),
      };

      for (const item of queue) {
        if (!item.id) continue;
        await tallybizDb.offlineVouchers.update(item.id, { status: 'SYNCING', errorMessage: undefined });
        notifyQueueChanged();

        try {
          const res = await fetch(item.endpoint, {
            method: item.method,
            headers,
            body: JSON.stringify(item.payload),
          });

          if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            await tallybizDb.offlineVouchers.update(item.id, {
              status: 'FAILED',
              errorMessage: `HTTP ${res.status}: ${errBody.slice(0, 120) || 'Server rejected voucher'}`,
            });
            failed++;
          } else {
            await tallybizDb.offlineVouchers.delete(item.id);
            synced++;
          }
        } catch (netErr) {
          await tallybizDb.offlineVouchers.update(item.id, {
            status: 'PENDING',
            errorMessage: 'Waiting for connection',
          });
          break; // Stop loop if network dropped again
        }
        notifyQueueChanged();
      }
    } finally {
      activeSyncPromise = null;
      notifyQueueChanged();
    }
    return { synced, failed };
  })();

  return activeSyncPromise;
}
