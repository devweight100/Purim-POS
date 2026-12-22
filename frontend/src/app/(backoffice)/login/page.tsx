"use client";
import { VersionBadge } from '@/components/common/VersionInfo';

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { RemoteIdentity } from "@/lib/types";
import { useAuthStore } from "@/lib/store/auth-store";
import { homePathFor } from "@/lib/mobile";
import { errorText } from "@/lib/api-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "sonner";
import { ShoppingBag, Sparkles } from "lucide-react";

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const { login, loginWithGoogle } = useAuthStore();
  // Google login from outside the shop (owner 2026-12-22, docs/google-login.md): the visitor signed in to the shop's
  // Cloudflare Access gate (e.g. with Google); when that e-mail is linked to a user, one button signs in as them.
  const [identity, setIdentity] = useState<RemoteIdentity | null>(null);
  const googleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let alive = true;
    api.auth
      .remoteIdentity()
      .then((r) => {
        if (!alive) return;
        setIdentity(r);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  // the Google button takes the focus once it shows (Enter signs in)
  const linked = !!identity?.user;
  useEffect(() => {
    if (linked) googleRef.current?.focus();
  }, [linked]);

  const handleGoogle = async () => {
    setIsLoading(true);
    try {
      const res = await loginWithGoogle();
      if (res.success) {
        toast.success("เข้าสู่ระบบสำเร็จ");
        window.location.href = homePathFor(useAuthStore.getState().user);
      } else {
        toast.error(res.error || "เข้าสู่ระบบด้วย Google ไม่สำเร็จ");
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleLogin = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!username.trim() || !password.trim()) {
      toast.error("กรุณากรอกชื่อผู้ใช้งานและรหัสผ่าน");
      return;
    }
    setIsLoading(true);
    try {
      const res = await login(username.trim(), password.trim());
      if (res?.success) {
        toast.success("เข้าสู่ระบบสำเร็จ");
        // phones of users who may see the summary land on /m, everything else on the POS
        window.location.href = homePathFor(useAuthStore.getState().user);
      } else {
        toast.error(res?.error || "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง");
      }
    } catch (err) {
      toast.error(errorText(err) || "ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-dvh flex items-center justify-center bg-slate-100 px-4 py-6 sm:py-8">
      <Card className="relative z-10 w-full max-w-md border-slate-200 bg-white shadow-xl sm:shadow-2xl rounded-3xl overflow-hidden">
        <CardHeader className="flex flex-col items-center space-y-2 pt-7 pb-5 px-5 border-b border-slate-100 bg-slate-50/70 text-center">
          <div className="w-16 h-16 rounded-2xl bg-indigo-600 flex items-center justify-center mb-1 text-white shadow-md">
            <ShoppingBag className="w-8 h-8" />
          </div>
          <CardTitle className="text-2xl sm:text-[26px] font-black text-slate-900">ร้านปุริม POS</CardTitle>
          <CardDescription className="text-slate-600 text-sm font-medium">
            ระบบจัดการหน้าร้านและการขาย (Purim Point of Sale)
          </CardDescription>
        </CardHeader>

        <CardContent className="p-6 sm:p-8 space-y-5">
          {identity?.user && (
            <div className="space-y-2" data-testid="login-google">
              <Button
                ref={googleRef}
                type="button"
                disabled={isLoading}
                onClick={handleGoogle}
                data-testid="login-google-button"
                className="w-full h-auto min-h-13 py-2.5 text-base font-bold bg-white text-slate-900 border-2 border-slate-300 hover:bg-slate-50 rounded-xl shadow-sm flex items-center justify-center gap-3 cursor-pointer"
              >
                <GoogleMark />
                <span className="flex flex-col items-start text-left leading-tight">
                  <span>เข้าสู่ระบบด้วย Google</span>
                  <span className="text-xs font-semibold text-slate-600 break-all">
                    {identity.user.fullName} · {identity.email}
                  </span>
                </span>
              </Button>
              <p className="text-center text-xs text-slate-500">หรือเข้าด้วยชื่อผู้ใช้และรหัสผ่านด้านล่าง</p>
            </div>
          )}
          {identity?.email && !identity.user && (
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900" data-testid="login-google-unlinked">
              อีเมล {identity.email} ยังไม่ได้ผูกกับผู้ใช้ของร้าน ให้ผู้ดูแลร้านใส่อีเมลนี้ที่หน้า &quot;ผู้ใช้งาน&quot; แล้วจะกดเข้าสู่ระบบด้วย Google ได้
            </p>
          )}
          <form onSubmit={handleLogin} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="username" className="text-sm font-bold text-slate-700">
                ชื่อผู้ใช้งาน
              </label>
              <Input
                id="username"
                type="text"
                autoComplete="username"
                placeholder="กรอกชื่อผู้ใช้"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="h-12 border-slate-300 bg-white text-base font-semibold rounded-xl focus:border-indigo-500 shadow-inner"
                required
                disabled={isLoading}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="password" className="text-sm font-bold text-slate-700">
                รหัสผ่าน
              </label>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                placeholder="กรอกรหัสผ่าน"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-12 border-slate-300 bg-white text-base font-semibold rounded-xl focus:border-indigo-500 shadow-inner"
                required
                disabled={isLoading}
              />
            </div>

            <Button
              type="submit"
              disabled={isLoading}
              className="w-full h-13 text-base sm:text-lg font-bold bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl shadow-md transition-all mt-2 flex items-center justify-center gap-2 cursor-pointer"
            >
              {isLoading ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>กำลังเข้าสู่ระบบ...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>เข้าสู่ระบบ (Login)</span>
                </>
              )}
            </Button>
          </form>

          <div className="pt-4 border-t border-slate-100 text-center text-[13px] text-slate-500">
            <p>ลืมรหัสผ่าน? ติดต่อผู้ดูแลร้าน (Admin) เพื่อตั้งรหัสใหม่</p>
            <VersionBadge className="mx-auto mt-2" />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/** Google "G" mark (four colours), drawn inline: no request to Google. */
function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="h-6 w-6 shrink-0" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}
