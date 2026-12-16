import { apiFetch, getApiBaseUrl, getAuthToken } from '@/lib/api';

export interface BackupFile {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
}

export interface BackupVerifyResult {
  ok: boolean;
  fileName: string;
  sizeBytes: number;
  checkedAt?: string;
  message?: string;
}

export interface BackupStatus {
  lastAutoBackupAt: string | null;
  lastBackupAt: string | null;
  lastBackupFile: string | null;
  lastBackupOk: boolean | null;
  lastError: string | null;
  lastVerify: BackupVerifyResult | null;
  nextRunAt: string | null;
  offsiteDir?: string | null;
  lastOffsiteAt?: string | null;
  lastOffsiteOk?: boolean | null;
  lastOffsiteError?: string | null;
}

export interface CreateBackupResult {
  success: boolean;
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  verify?: BackupVerifyResult;
}

/** Backup file as the server lists it (older servers: `filename`). */
interface BackupFileJson {
  fileName?: string;
  filename?: string;
  sizeBytes?: number;
  createdAt?: string;
}

function normalizeFile(raw: BackupFileJson | null | undefined): BackupFile {
  return {
    fileName: String(raw?.fileName ?? raw?.filename ?? ''),
    sizeBytes: Number(raw?.sizeBytes ?? 0),
    createdAt: String(raw?.createdAt ?? ''),
  };
}

export const backupService = {
  async list(): Promise<BackupFile[]> {
    const res = await apiFetch<BackupFileJson[] | { data?: BackupFileJson[] } | null>('/server-control/backups');
    const arr = Array.isArray(res) ? res : res?.data ?? [];
    return arr.map(normalizeFile).filter((f: BackupFile) => f.fileName);
  },

  async create(): Promise<CreateBackupResult> {
    const res = await apiFetch<(BackupFileJson & { success?: boolean; verify?: BackupVerifyResult }) | null>('/server-control/backup', { method: 'POST' });
    return {
      success: !!res?.success,
      fileName: String(res?.fileName ?? res?.filename ?? ''),
      sizeBytes: Number(res?.sizeBytes ?? 0),
      createdAt: String(res?.createdAt ?? ''),
      verify: res?.verify,
    };
  },

  /** Optional endpoint (needs a controller route); returns null when unavailable. */
  async status(): Promise<BackupStatus | null> {
    try {
      return await apiFetch<BackupStatus>('/server-control/backup-status');
    } catch {
      return null;
    }
  },

  /** Set the folder (another disk / USB / cloud-synced folder) that receives a copy of every backup. */
  async setOffsiteDir(offsiteDir: string): Promise<{ success: boolean; offsiteDir: string | null }> {
    return apiFetch<{ success: boolean; offsiteDir: string | null }>('/server-control/backup-settings', { method: 'PUT', body: JSON.stringify({ offsiteDir }) });
  },

  /** Download a backup file to this computer. */
  async download(fileName: string): Promise<void> {
    const res = await fetch(`${getApiBaseUrl()}/server-control/backups/${encodeURIComponent(fileName)}/download`, {
      headers: { Authorization: `Bearer ${getAuthToken() || ''}` },
    });
    if (!res.ok) throw new Error(`ดาวน์โหลดไม่สำเร็จ (HTTP ${res.status})`);
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  },

  /** Optional endpoint (needs a controller route); returns null when unavailable. */
  async verify(fileName: string): Promise<BackupVerifyResult | null> {
    try {
      return await apiFetch<BackupVerifyResult>(`/server-control/backup-verify?file=${encodeURIComponent(fileName)}`, {
        method: 'POST',
      });
    } catch {
      return null;
    }
  },
};

// ───── Full backup (database + photos + settings) and restore, docs/full-backup-restore.md ─────

/** What kind of file a backup list entry is (decides its badge and which buttons it gets). */
export type BackupKind = 'full' | 'before-restore' | 'uploaded' | 'database' | 'snapshot';

export function backupKind(fileName: string): BackupKind {
  if (fileName.startsWith('uploaded-')) return 'uploaded';
  if (fileName.endsWith('-before-restore.purimbak')) return 'before-restore';
  if (fileName.endsWith('.purimbak')) return 'full';
  if (fileName.endsWith('.json')) return 'snapshot';
  return 'database';
}

/** A file the server can restore from (.json snapshots cannot). */
export function canRestore(fileName: string): boolean {
  return /\.(purimbak|dump)$/.test(fileName);
}

export interface FullBackupSummary {
  createdAt: string;
  reason?: string;
  appVersion?: string | null;
  database?: string;
  migrationCount?: number;
  counts?: Record<string, number>;
  lastSaleAt?: string | null;
  photoCount?: number;
  hasSettings?: boolean;
}

export interface RestoreInspect extends FullBackupSummary {
  fileName: string;
  kind: 'full' | 'database';
  sizeBytes: number;
  newerThanProgram: boolean;
}

export interface RestoreStep {
  key: string;
  label: string;
  state: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  message?: string;
}

export interface RestoreStatus {
  state: 'idle' | 'running' | 'done' | 'failed';
  fileName: string | null;
  kind: 'full' | 'database' | null;
  startedAt: string | null;
  finishedAt: string | null;
  message: string;
  steps: RestoreStep[];
  safetyBackup: string | null;
  restarting: boolean;
}

export const fullBackupService = {
  async create(): Promise<{ fileName: string; sizeBytes: number; manifest: FullBackupSummary; offsite?: { ok: boolean; dir: string | null; message?: string } }> {
    return apiFetch('/server-control/full-backup', { method: 'POST' });
  },

  async inspect(fileName: string): Promise<RestoreInspect> {
    return apiFetch<RestoreInspect>(`/server-control/restore/inspect?file=${encodeURIComponent(fileName)}`);
  },

  /** Restore status; null while the server cannot answer (it restarts at the end of a restore). */
  async status(): Promise<RestoreStatus | null> {
    try {
      const res = await fetch(`${getApiBaseUrl()}/server-control/restore/status`, { cache: 'no-store' });
      if (!res.ok) return null;
      return (await res.json()) as RestoreStatus;
    } catch {
      return null;
    }
  },

  async start(fileName: string, password: string): Promise<{ started: boolean }> {
    return apiFetch('/server-control/restore/start', { method: 'POST', body: JSON.stringify({ fileName, password }) });
  },

  /**
   * Send a backup file from this computer to the server in 8 MB pieces (the web server forwards at most
   * 10 MB per request); returns the name the server stored it under.
   */
  async upload(file: File, onProgress: (sent: number, total: number) => void): Promise<string> {
    const start = await apiFetch<{ uploadId: string; chunkSize: number }>('/server-control/restore/upload/start', {
      method: 'POST',
      body: JSON.stringify({ fileName: file.name, size: file.size }),
    });
    const size = start.chunkSize || 8 * 1024 * 1024;
    let offset = 0;
    onProgress(0, file.size);
    while (offset < file.size) {
      const piece = file.slice(offset, offset + size);
      let tries = 0;
      for (;;) {
        const res = await fetch(`${getApiBaseUrl()}/server-control/restore/upload/${start.uploadId}?offset=${offset}`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${getAuthToken() || ''}`, 'Content-Type': 'application/octet-stream' },
          body: piece,
        }).catch(() => null);
        if (res?.ok) break;
        if (res && res.status < 500) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.message || `อัปโหลดไม่สำเร็จ (HTTP ${res.status})`);
        }
        if (++tries >= 3) throw new Error('อัปโหลดไม่สำเร็จ — ตรวจการเชื่อมต่อกับเครื่องแม่แล้วลองใหม่');
        await new Promise((r) => setTimeout(r, 1000 * tries));
      }
      offset += piece.size;
      onProgress(offset, file.size);
    }
    const fin = await apiFetch<{ fileName: string }>(`/server-control/restore/upload/${start.uploadId}/finish`, { method: 'POST' });
    return fin.fileName;
  },

  /** Download through a short-lived link: the browser saves straight to disk (big files never sit in memory). */
  async download(fileName: string): Promise<void> {
    const { url } = await apiFetch<{ url: string }>(`/server-control/backups/${encodeURIComponent(fileName)}/download-link`, { method: 'POST' });
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  },
};

export function describeBackupError(err: unknown): string {
  const status = (err as { status?: number })?.status;
  if (status === 401) return 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่';
  if (status === 403) return 'ไม่มีสิทธิ์ใช้งานการสำรองข้อมูล (เฉพาะ ADMIN/MANAGER)';
  const msg = err instanceof Error ? err.message : '';
  return msg ? `สำรองข้อมูลไม่สำเร็จ: ${msg}` : 'สำรองข้อมูลไม่สำเร็จ';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
