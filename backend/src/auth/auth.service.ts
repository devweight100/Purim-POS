import { Injectable, UnauthorizedException, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { UserRole } from '@prisma/client';
import { loginThrottle } from './login-throttle';
import type { StaffRemoteInfo } from '../remote-access/staff-remote';
import { MIN_PASSWORD_LENGTH, normalizePermissions } from './permissions';
import { normalizeLinkedEmail } from '../../../shared/src/linked-email';

const LINKED_EMAIL_INVALID = 'อีเมล Google ไม่ถูกต้อง';
const LINKED_EMAIL_TAKEN = 'อีเมล Google นี้ผูกกับผู้ใช้คนอื่นอยู่แล้ว';

const PIN_PATTERN = /^\d{4,6}$/;
/** Credentials shipped by the seed / printed in old docs. Logging in with one forces a change. */
const DEFAULT_PASSWORDS = new Set(['admin123', 'cashier123', 'admin', 'password', '123456', '12345678']);
const DEFAULT_PINS = new Set(['0000', '1234', '1111', '123456', '000000']);
const PIN_UNUSABLE_MESSAGE = 'PIN นี้ใช้ไม่ได้ (เดาง่ายหรือไม่ปลอดภัย) กรุณาเลือก PIN อื่น';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService
  ) {}

  async validateUser(username: string, pass: string): Promise<any> {
    const user = await this.prisma.user.findUnique({ where: { username } });
    if (user && user.isActive && await bcrypt.compare(pass, user.password)) {
      const { password, pinCode, ...result } = user;
      return result;
    }
    return null;
  }

  /** Logins from outside the shop (staff remote host, Cloudflare Access) are written to the audit log. */
  private async auditRemoteLogin(userId: string, method: 'password' | 'pin' | 'google', remote?: StaffRemoteInfo) {
    if (!remote) return;
    await this.prisma.auditLog.create({
      data: { userId, action: 'LOGIN_REMOTE', entity: 'User', entityId: userId, details: { method, via: 'remote', host: remote.host, accessEmail: remote.email, ip: remote.ip } },
    });
  }

  async login(loginDto: LoginDto, ip = 'unknown', remote?: StaffRemoteInfo) {
    const throttleKey = `pwd:${ip}:${String(loginDto.username || '').toLowerCase()}`;
    loginThrottle.assertAllowed(throttleKey);
    const user = await this.validateUser(loginDto.username, loginDto.password);
    if (!user) {
      loginThrottle.fail(throttleKey);
      throw new UnauthorizedException('ชื่อผู้ใช้งานหรือรหัสผ่านไม่ถูกต้อง หรือบัญชีถูกระงับ');
    }
    loginThrottle.succeed(throttleKey);
    if (DEFAULT_PASSWORDS.has(loginDto.password) && !user.mustChangePassword) {
      await this.prisma.user.update({ where: { id: user.id }, data: { mustChangePassword: true } });
      user.mustChangePassword = true;
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });
    await this.auditRemoteLogin(user.id, 'password', remote);

    return {
      access_token: this.signFor(user),
      user,
    };
  }

  /** JWT carries the user's tokenVersion: bumping it (password/PIN/role change, deactivation) revokes old tokens. */
  signFor(user: { id: string; username: string; role: any; tokenVersion?: number | null }) {
    return this.jwtService.sign({ username: user.username, sub: user.id, role: user.role, tv: user.tokenVersion ?? 0 });
  }

  /**
   * Who the visitor is to Cloudflare Access (owner 2026-12-22, docs/google-login.md): only for requests that came
   * through the staff remote host with a verified Access JWT (req.staffRemote). `user` = the active shop user
   * linked to that e-mail, if any; the login page then offers "เข้าสู่ระบบด้วย Google".
   */
  async remoteIdentity(remote?: StaffRemoteInfo) {
    const email = remote?.email ? remote.email.toLowerCase() : '';
    if (!email) return { remote: !!remote, email: null, user: null };
    const user = await this.prisma.user.findUnique({ where: { googleEmail: email }, select: { username: true, fullName: true, isActive: true } });
    return { remote: true, email, user: user?.isActive ? { username: user.username, fullName: user.fullName } : null };
  }

  /**
   * Sign in as the user linked to the visitor's verified Cloudflare Access e-mail (Google login at the gate). The
   * e-mail comes only from the JWT the server verified itself, never from the request body; LAN requests (no Access
   * JWT) are refused. The user's role and permissions apply as with a password login; audited LOGIN_REMOTE.
   */
  async loginWithGoogle(remote?: StaffRemoteInfo) {
    const email = remote?.email ? remote.email.toLowerCase() : '';
    if (!email) throw new UnauthorizedException('เข้าสู่ระบบด้วย Google ได้เฉพาะตอนเข้าจากนอกร้าน (ผ่านหน้าล็อกอิน Google ของร้าน)');
    const u = await this.prisma.user.findUnique({ where: { googleEmail: email } });
    if (!u) throw new UnauthorizedException(`อีเมล ${email} ยังไม่ได้ผูกกับผู้ใช้ของร้าน ให้ผู้ดูแลร้านใส่อีเมลนี้ที่หน้าผู้ใช้งาน`);
    if (!u.isActive) throw new UnauthorizedException('บัญชีนี้ถูกระงับ ติดต่อผู้ดูแลร้าน');
    await this.prisma.user.update({ where: { id: u.id }, data: { lastLoginAt: new Date() } });
    await this.auditRemoteLogin(u.id, 'google', remote);
    const { password, pinCode, ...user } = u;
    return { access_token: this.signFor(u), user };
  }

  /** The linked Google e-mail of a create / update: undefined = not sent, null = clear, else the stored form. */
  private async linkedEmailFor(raw: unknown, userId?: string): Promise<string | null | undefined> {
    if (raw === undefined) return undefined;
    const v = normalizeLinkedEmail(raw);
    if (v === null) throw new BadRequestException(LINKED_EMAIL_INVALID);
    if (!v) return null;
    const other = await this.prisma.user.findUnique({ where: { googleEmail: v }, select: { id: true } });
    if (other && other.id !== userId) throw new BadRequestException(LINKED_EMAIL_TAKEN);
    return v;
  }

  async loginWithPin(pin: string, ip = 'unknown', remote?: StaffRemoteInfo) {
    const throttleKey = `pin:${ip}`;
    loginThrottle.assertAllowed(throttleKey);
    if (typeof pin !== 'string' || !PIN_PATTERN.test(pin)) {
      loginThrottle.fail(throttleKey);
      throw new UnauthorizedException('รหัส PIN ไม่ถูกต้อง');
    }
    const users = await this.prisma.user.findMany({
      where: { isActive: true, pinCode: { not: null } },
    });

    for (const u of users) {
      if (u.pinCode && await bcrypt.compare(pin, u.pinCode)) {
        // A PIN is identified by itself alone (no username), so a success must NOT clear the
        // failures counted for this IP: otherwise "4 wrong guesses + own PIN" repeats forever.
        if (DEFAULT_PINS.has(pin) && !u.mustChangePassword) {
          await this.prisma.user.update({ where: { id: u.id }, data: { mustChangePassword: true } });
          u.mustChangePassword = true;
        }
        await this.prisma.user.update({
          where: { id: u.id },
          data: { lastLoginAt: new Date() },
        });
        await this.auditRemoteLogin(u.id, 'pin', remote);

        const { password, pinCode, ...user } = u;
        return {
          access_token: this.signFor(u),
          user,
        };
      }
    }

    loginThrottle.fail(throttleKey);
    throw new UnauthorizedException('รหัส PIN ไม่ถูกต้อง');
  }

  /** PIN login identifies the user by PIN alone, so PINs must be valid and unique. */
  private async assertPinUsable(pin: string, exceptUserId?: string, onTaken?: () => void) {
    if (!PIN_PATTERN.test(pin)) throw new BadRequestException('PIN ต้องเป็นตัวเลข 4-6 หลัก');
    if (DEFAULT_PINS.has(pin)) throw new BadRequestException(PIN_UNUSABLE_MESSAGE);
    const others = await this.prisma.user.findMany({
      where: { pinCode: { not: null }, ...(exceptUserId ? { id: { not: exceptUserId } } : {}) },
      select: { pinCode: true },
    });
    for (const o of others) {
      if (o.pinCode && await bcrypt.compare(pin, o.pinCode)) {
        onTaken?.();
        // Same message as a guessable PIN, so the answer does not reveal that a colleague uses it.
        throw new BadRequestException(PIN_UNUSABLE_MESSAGE);
      }
    }
  }

  /** Never allow the last active ADMIN to be demoted or disabled (would lock everyone out). */
  private async assertNotLastAdmin(userId: string) {
    const remaining = await this.prisma.user.count({ where: { role: 'ADMIN', isActive: true, id: { not: userId } } });
    if (remaining === 0) throw new BadRequestException('ต้องมีผู้ดูแลระบบ (ADMIN) ที่ใช้งานได้อย่างน้อย 1 คน');
  }

  /** Self-service change of password (and optionally PIN). Clears the forced-change flag. */
  async changeOwnCredentials(userId: string, body: { currentPassword?: string; newPassword?: string; newPin?: string }, ip = 'unknown') {
    // Throttled like PIN login: a wrong current password or a PIN that is already taken counts as
    // a failure (per user and per IP), so the endpoint cannot be used to enumerate staff PINs.
    const userKey = `cred-change:${userId}`;
    const ipKey = `cred-change-ip:${ip}`;
    loginThrottle.assertAllowed(userKey);
    loginThrottle.assertAllowed(ipKey);
    const failed = () => { loginThrottle.fail(userKey); loginThrottle.fail(ipKey); };
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.isActive) throw new UnauthorizedException();
    const current = String(body.currentPassword || '');
    if (!current || !(await bcrypt.compare(current, user.password))) { failed(); throw new BadRequestException('รหัสผ่านปัจจุบันไม่ถูกต้อง'); }
    const next = String(body.newPassword || '').trim();
    if (next.length < 8) throw new BadRequestException('รหัสผ่านใหม่ต้องยาวอย่างน้อย 8 ตัวอักษร');
    if (DEFAULT_PASSWORDS.has(next) || next.toLowerCase() === user.username.toLowerCase() || next === current) {
      throw new BadRequestException('รหัสผ่านใหม่เดาง่ายเกินไปหรือซ้ำกับรหัสเดิม');
    }
    const data: any = { password: await bcrypt.hash(next, 10), mustChangePassword: false, tokenVersion: { increment: 1 } };
    const newPin = String(body.newPin || '').trim();
    let pinIsDefault = false;
    if (user.pinCode) {
      for (const d of DEFAULT_PINS) {
        if (await bcrypt.compare(d, user.pinCode)) { pinIsDefault = true; break; }
      }
    }
    if (pinIsDefault && !newPin) throw new BadRequestException('PIN ปัจจุบันเป็นค่าเริ่มต้น กรุณาตั้ง PIN ใหม่ด้วย');
    if (newPin) {
      await this.assertPinUsable(newPin, user.id, failed);
      data.pinCode = await bcrypt.hash(newPin, 10);
    }
    const updated = await this.prisma.user.update({ where: { id: user.id }, data });
    // Old tokens are revoked (tokenVersion bumped); hand the caller a fresh one.
    return { success: true, message: 'เปลี่ยนรหัสผ่านเรียบร้อยแล้ว', access_token: this.signFor(updated) };
  }

  /** Whether this user's PIN is one of the well-known defaults (UI asks for a new one). */
  async hasDefaultPin(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { pinCode: true } });
    if (!user?.pinCode) return false;
    for (const d of DEFAULT_PINS) if (await bcrypt.compare(d, user.pinCode)) return true;
    return false;
  }

  async register(registerDto: RegisterDto) {
    const existing = await this.prisma.user.findUnique({ where: { username: registerDto.username } });
    if (existing) {
      throw new BadRequestException('ชื่อผู้ใช้นี้มีอยู่ในระบบแล้ว');
    }

    if (typeof registerDto.password !== 'string' || registerDto.password.trim().length < MIN_PASSWORD_LENGTH) {
      throw new BadRequestException(`รหัสผ่านต้องยาวอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`);
    }
    const permissions = registerDto.permissions === undefined ? undefined : normalizePermissions(registerDto.permissions);
    const googleEmail = await this.linkedEmailFor(registerDto.googleEmail);
    const hashedPassword = await bcrypt.hash(registerDto.password, 10);
    let hashedPin: string | undefined = undefined;
    if (registerDto.pinCode) {
      await this.assertPinUsable(registerDto.pinCode);
      hashedPin = await bcrypt.hash(registerDto.pinCode, 10);
    }
    const user = await this.prisma.user.create({
      data: {
        ...registerDto,
        googleEmail: googleEmail ?? null,
        ...(permissions !== undefined ? { permissions } : {}),
        password: hashedPassword,
        pinCode: hashedPin,
        mustChangePassword: DEFAULT_PASSWORDS.has(registerDto.password),
      },
    });
    const { password, pinCode, ...result } = user;
    return result;
  }

  async getProfile(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (user) {
      const { password, pinCode, ...result } = user;
      return result;
    }
    throw new UnauthorizedException();
  }

  // Admin User Management
  async getAllUsers() {
    const users = await this.prisma.user.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        permissions: true,
        isActive: true,
        lastLoginAt: true,
        googleEmail: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return users;
  }

  async updateUser(id: string, data: { fullName?: string; role?: UserRole; permissions?: any; password?: string; pinCode?: string; isActive?: boolean; googleEmail?: string | null }) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException('ไม่พบผู้ใช้งานนี้');

    const updatePayload: any = {};
    const losesAdmin = user.role === 'ADMIN' && user.isActive && ((data.role && data.role !== 'ADMIN') || data.isActive === false);
    if (losesAdmin) await this.assertNotLastAdmin(id);
    if (data.role && !Object.values(UserRole).includes(data.role)) throw new BadRequestException('ตำแหน่งไม่ถูกต้อง');
    if (data.fullName) updatePayload.fullName = data.fullName;
    const googleEmail = await this.linkedEmailFor(data.googleEmail, id);
    if (googleEmail !== undefined) updatePayload.googleEmail = googleEmail;
    if (data.role) updatePayload.role = data.role;
    if (data.permissions !== undefined) updatePayload.permissions = normalizePermissions(data.permissions);
    if (data.isActive !== undefined) {
      if (typeof data.isActive !== 'boolean') throw new BadRequestException('สถานะการใช้งานไม่ถูกต้อง');
      updatePayload.isActive = data.isActive;
    }
    if (data.password !== undefined && data.password !== null && typeof data.password !== 'string') throw new BadRequestException('รหัสผ่านไม่ถูกต้อง');
    if (data.pinCode !== undefined && data.pinCode !== null && typeof data.pinCode !== 'string') throw new BadRequestException('PIN ต้องเป็นตัวเลข 4-6 หลัก');
    if (data.fullName !== undefined && typeof data.fullName !== 'string') throw new BadRequestException('ชื่อไม่ถูกต้อง');

    if (data.password && data.password.trim()) {
      if (data.password.trim().length < MIN_PASSWORD_LENGTH) throw new BadRequestException(`รหัสผ่านต้องยาวอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`);
      updatePayload.password = await bcrypt.hash(data.password.trim(), 10);
      updatePayload.mustChangePassword = DEFAULT_PASSWORDS.has(data.password.trim());
    }
    if (data.pinCode && data.pinCode.trim()) {
      await this.assertPinUsable(data.pinCode.trim(), id);
      updatePayload.pinCode = await bcrypt.hash(data.pinCode.trim(), 10);
    }
    // Revoke existing sessions when credentials, role, permissions or active state change.
    const sensitive = ['password', 'pinCode', 'role', 'permissions', 'isActive'].some((k) => k in updatePayload);
    if (sensitive) updatePayload.tokenVersion = { increment: 1 };

    const updated = await this.prisma.user.update({
      where: { id },
      data: updatePayload,
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        permissions: true,
        isActive: true,
        lastLoginAt: true,
        googleEmail: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return updated;
  }

  async toggleUserActive(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException('ไม่พบผู้ใช้งานนี้');
    if (user.isActive && user.role === 'ADMIN') await this.assertNotLastAdmin(id);

    return this.prisma.user.update({
      where: { id },
      data: { isActive: !user.isActive, tokenVersion: { increment: 1 } },
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        permissions: true,
        isActive: true,
      },
    });
  }
}
