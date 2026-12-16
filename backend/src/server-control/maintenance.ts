/**
 * Maintenance mode while a restore runs (docs/full-backup-restore.md): every API request except the restore
 * status answers 503, so no sale or stock change is written into the database that is about to be replaced.
 * POS screens keep working offline (sales wait in the outbox and are sent once the server is back).
 */
let active: { since: string; reason: string } | null = null;

export const maintenance = {
  start(reason: string) {
    active = { since: new Date().toISOString(), reason };
  },
  stop() {
    active = null;
  },
  get active() {
    return active;
  },
};

const ALLOWED = [/^\/api\/server-control\/restore\/status(?:\?|$)/];

export function maintenanceMiddleware(req: any, res: any, next: () => void) {
  if (!active) return next();
  const url = String(req.originalUrl || req.url || '');
  if (!url.startsWith('/api') || ALLOWED.some((r) => r.test(url))) return next();
  res.status(503).json({
    statusCode: 503,
    code: 'MAINTENANCE',
    message: 'เซิร์ฟเวอร์กำลังกู้คืนข้อมูล กรุณารอสักครู่ (ประมาณ 1-10 นาที) แล้วลองใหม่',
  });
}
