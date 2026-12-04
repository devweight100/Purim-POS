import * as http from 'http';
import { startShopGateway } from '../online-shop/public-exposure';
import { FAKE_STAFF_HOST, startFakeAccess, withEnv, type FakeAccess } from '../../test/fake-cf-access';
import { remoteVisitorIp, requestExposure, startStaffGateway } from './staff-remote';

describe('staff remote gateway (Cloudflare Access in front of the whole app)', () => {
  let fake: FakeAccess;
  let target: http.Server;
  let gw: http.Server;
  let shopGw: http.Server;
  let restore: () => void;
  let seen: { url?: string; method?: string; headers?: http.IncomingHttpHeaders; body?: string } = {};
  let port = 0;
  let shopPort = 0;

  beforeAll(async () => {
    fake = await startFakeAccess();
    restore = withEnv({ ...fake.env, SHOP_PUBLIC_HOST: 'shop.example.com' });
    target = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen = { url: req.url, method: req.method, headers: req.headers, body };
        res.end('app:' + req.url);
      });
    });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', () => r()));
    const t = `http://127.0.0.1:${(target.address() as any).port}`;
    port = 30000 + Math.floor(Math.random() * 10000);
    shopPort = port + 10000;
    gw = startStaffGateway({ port, target: t });
    shopGw = startShopGateway({ port: shopPort, target: t });
    await Promise.all([new Promise((r) => gw.once('listening', r)), new Promise((r) => shopGw.once('listening', r))]);
  });
  afterAll(async () => {
    restore();
    await new Promise((r) => gw.close(r));
    await new Promise((r) => shopGw.close(r));
    await new Promise((r) => target.close(r));
    await fake.close();
  });

  const call = (p: number, path: string, headers: Record<string, string> = {}, method = 'GET', body?: string) =>
    new Promise<{ status: number; body: string; type: string }>((resolve, reject) => {
      const req = http.request(`http://127.0.0.1:${p}${path}`, { method, headers }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => resolve({ status: res.statusCode || 0, body: b, type: String(res.headers['content-type'] || '') }));
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  const cf = (token?: string) => ({ host: FAKE_STAFF_HOST, 'cf-ray': '8f-SIN', 'cf-connecting-ip': '203.0.113.77', ...(token ? { 'cf-access-jwt-assertion': token } : {}) });

  it('without a valid Access JWT nothing is forwarded: Thai 403 page', async () => {
    const bad = [undefined, 'junk', fake.sign({ aud: ['0'.repeat(64)] }), fake.sign({ iss: 'https://other.cloudflareaccess.com' }), fake.sign({ exp: Math.floor(Date.now() / 1000) - 3600 }), fake.sign({}, { key: fake.otherKey })];
    for (const t of bad) {
      seen = {};
      const r = await call(port, '/login', cf(t));
      expect([t?.slice(0, 20), r.status]).toEqual([t?.slice(0, 20), 403]);
      expect(r.type).toContain('text/html');
      expect(r.body).toContain('ยืนยันอีเมล');
      expect(seen.url).toBeUndefined();
    }
  });

  it('another host name is 404 (the gateway serves only the staff host)', async () => {
    seen = {};
    expect((await call(port, '/login', { ...cf(fake.sign()), host: 'shop.example.com' })).status).toBe(404);
    expect((await call(port, '/login', { ...cf(fake.sign()), host: '127.0.0.1' })).status).toBe(404);
    expect(seen.url).toBeUndefined();
  });

  it('a valid JWT (header or cookie) reaches every path and method; x-purim-* dropped, visitor address passed on', async () => {
    const t = fake.sign();
    let r = await call(port, '/products?x=1', { ...cf(t), 'x-purim-public': '1', 'x-purim-admin': 'y' });
    expect(r).toMatchObject({ status: 200, body: 'app:/products?x=1' });
    expect(seen.headers?.['x-purim-public']).toBeUndefined();
    expect(seen.headers?.['x-purim-admin']).toBeUndefined();
    expect(seen.headers?.['x-forwarded-for']).toBe('203.0.113.77');
    expect(seen.headers?.host).toBe(FAKE_STAFF_HOST);
    const { 'cf-access-jwt-assertion': _drop, ...noHeader } = cf(t) as Record<string, string>;
    r = await call(port, '/api/products/1', { ...noHeader, cookie: `CF_Authorization=${t}`, 'content-type': 'application/json' }, 'PATCH', '{"a":1}');
    expect(r.status).toBe(200);
    expect(seen).toMatchObject({ method: 'PATCH', body: '{"a":1}' });
  });

  it('the allowed e-mail list is enforced', async () => {
    const back = withEnv({ CF_ACCESS_ALLOWED_EMAILS: 'owner@example.com, staff@example.com' });
    try {
      expect((await call(port, '/m', cf(fake.sign({ email: 'Staff@Example.com' })))).status).toBe(200);
      expect((await call(port, '/m', cf(fake.sign({ email: 'stranger@example.com' })))).status).toBe(403);
    } finally {
      back();
    }
  });

  it('the shop gateway never serves staff paths, even for the staff host with a valid JWT', async () => {
    for (const p of ['/login', '/pos', '/api/products', '/m']) {
      seen = {};
      expect((await call(shopPort, p, cf(fake.sign()))).status).toBe(404);
      expect(seen.url).toBeUndefined();
    }
  });

  it('host decision + visitor address helpers', () => {
    expect(requestExposure({ host: FAKE_STAFF_HOST })).toBe('staff');
    expect(requestExposure({ host: 'shop.example.com' })).toBe('shop');
    expect(requestExposure({ host: 'evil.example.com', 'cf-ray': 'x' })).toBe('shop');
    expect(requestExposure({ host: '192.168.1.9:3000' })).toBe('lan');
    expect(remoteVisitorIp({ 'cf-connecting-ip': '2001:db8::1' }, '127.0.0.1')).toBe('2001:db8::1');
    expect(remoteVisitorIp({ 'x-forwarded-for': '198.51.100.2, 127.0.0.1' }, '127.0.0.1')).toBe('198.51.100.2');
    expect(remoteVisitorIp({ 'cf-connecting-ip': '<script>' }, '::ffff:127.0.0.1')).toBe('127.0.0.1');
  });
});
