'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Lock, Mail, ShieldCheck, User } from 'lucide-react';
import { usePasswordValidation, PasswordToggleButton } from '@/hooks/use-password-toggle';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuthStore } from '@/stores/auth-store';
import { authApi } from '@/lib/api/auth';
import { toast } from 'sonner';

const USERNAME_REGEX = /^[a-z0-9_]+$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 发码按钮倒计时（秒）：同一邮箱 60 秒内不可重发 */
const RESEND_COUNTDOWN_SECONDS = 60;

/** 登录页输入行容器样式：与既有字段保持一致 */
const FIELD_SHELL =
  'flex h-14 items-center gap-3 rounded-2xl border border-[#d7e2f3] bg-white/[0.74] px-4 text-base text-slate-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.82),0_10px_24px_rgba(122,154,218,0.06)] transition-colors focus-within:border-[#92b4ff] focus-within:bg-white/[0.88]';

const FIELD_INPUT =
  'h-auto border-0 bg-transparent px-0 text-base text-slate-900 shadow-none outline-none ring-0 focus:border-0 focus:outline-none focus:ring-0 focus-visible:border-0 focus-visible:outline-none focus-visible:ring-0 focus-visible:ring-offset-0';

export function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const register = useAuthStore((s) => s.register);
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [sendingCode, setSendingCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const {
    password,
    confirmPassword,
    showPassword,
    showConfirmPassword,
    setPassword,
    setConfirmPassword,
    togglePassword,
    toggleConfirmPassword,
    isMatch,
  } = usePasswordValidation();

  // 发码后的 60 秒倒计时
  useEffect(() => {
    if (countdown <= 0) {
      return;
    }
    const timer = setTimeout(() => setCountdown((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const trimmedEmail = email.trim();
  const hasEmail = trimmedEmail.length > 0;

  const handleSendCode = async () => {
    if (!EMAIL_REGEX.test(trimmedEmail)) {
      toast.error('请输入正确的邮箱地址');
      return;
    }

    setSendingCode(true);
    try {
      const res = await authApi.sendEmailCode('register', trimmedEmail);
      toast.success(res.message || '验证码已发送，请在 10 分钟内完成注册');
      setCountdown(RESEND_COUNTDOWN_SECONDS);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '验证码发送失败，请重试');
    } finally {
      setSendingCode(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const trimmed = username.trim();

    if (!trimmed || !password) {
      toast.error('请填写用户名和密码');
      return;
    }

    if (trimmed.length < 3) {
      toast.error('用户名至少 3 个字符');
      return;
    }

    if (!USERNAME_REGEX.test(trimmed)) {
      toast.error('用户名只能包含英文字母、数字和下划线');
      return;
    }

    if (password.length < 8) {
      toast.error('密码至少 8 位字符');
      return;
    }

    if (password !== confirmPassword) {
      toast.error('两次输入的密码不一致');
      return;
    }

    // 邮箱选填：填了就必须通过验证码校验，否则服务端也会拒绝
    if (hasEmail) {
      if (!EMAIL_REGEX.test(trimmedEmail)) {
        toast.error('请输入正确的邮箱地址');
        return;
      }
      if (!/^\d{6}$/.test(emailCode.trim())) {
        toast.error('请输入 6 位邮箱验证码');
        return;
      }
    }

    setSubmitting(true);
    try {
      await register({
        username: trimmed,
        password,
        ...(hasEmail ? { email: trimmedEmail, emailCode: emailCode.trim() } : {}),
      });
      toast.success('注册成功');
      const redirect = searchParams.get('redirect');
      const target = redirect && redirect.startsWith('/') && !redirect.startsWith('//') ? redirect : '/destiny';
      router.push(target);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '注册失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="space-y-5" onSubmit={handleSubmit}>
      <div className="space-y-2.5">
        <Label htmlFor="register-username" className="text-base font-semibold text-slate-900">
          用户名
        </Label>
        <div className={FIELD_SHELL}>
          <User className="h-5 w-5 text-[#8ea0bc]" />
          <Input
            id="register-username"
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="your_username"
            className={FIELD_INPUT}
          />
        </div>
        <p className="text-xs text-slate-400">3-30 个字符，仅支持英文字母、数字和下划线</p>
      </div>

      <div className="space-y-2.5">
        <Label htmlFor="register-password" className="text-base font-semibold text-slate-900">
          密码
        </Label>
        <div className={`${FIELD_SHELL} relative`}>
          <Lock className="h-5 w-5 text-[#8ea0bc]" />
          <Input
            id="register-password"
            type={showPassword ? 'text' : 'password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="至少 8 位字符"
            className={`${FIELD_INPUT} pr-12`}
          />
          <PasswordToggleButton
            show={showPassword}
            onToggle={togglePassword}
            iconClassName="h-5 w-5"
            className="absolute right-4 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-[#97a7bf] transition-colors hover:bg-[#eef4ff] hover:text-[#3c6df3]"
          />
        </div>
      </div>

      <div className="space-y-2.5">
        <Label htmlFor="register-confirm-password" className="text-base font-semibold text-slate-900">
          确认密码
        </Label>
        <div className={`${FIELD_SHELL} relative`}>
          <Lock className="h-5 w-5 text-[#8ea0bc]" />
          <Input
            id="register-confirm-password"
            type={showConfirmPassword ? 'text' : 'password'}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="请再次输入密码"
            className={`${FIELD_INPUT} pr-12`}
          />
          <PasswordToggleButton
            show={showConfirmPassword}
            onToggle={toggleConfirmPassword}
            iconClassName="h-5 w-5"
            className="absolute right-4 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-[#97a7bf] transition-colors hover:bg-[#eef4ff] hover:text-[#3c6df3]"
          />
        </div>
        {isMatch !== null && (
          <p
            className={
              isMatch
                ? 'text-[13px] text-emerald-600'
                : 'text-[13px] text-rose-500'
            }
          >
            {isMatch ? '✓ 两次密码输入一致' : '✗ 两次密码输入不一致'}
          </p>
        )}
      </div>

      <div className="space-y-2.5">
        <Label htmlFor="register-email" className="text-base font-semibold text-slate-900">
          邮箱（选填）
        </Label>
        <div className={FIELD_SHELL}>
          <Mail className="h-5 w-5 text-[#8ea0bc]" />
          <Input
            id="register-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            className={FIELD_INPUT}
          />
        </div>
        <p className="text-xs text-day-muted">
          用于找回密码；填写后需完成验证码校验，也可以稍后在个人中心绑定
        </p>
      </div>

      {hasEmail && (
        <div className="space-y-2.5">
          <Label htmlFor="register-email-code" className="text-base font-semibold text-slate-900">
            邮箱验证码
          </Label>
          <div className={FIELD_SHELL}>
            <ShieldCheck className="h-5 w-5 text-[#8ea0bc]" />
            <Input
              id="register-email-code"
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={emailCode}
              onChange={(e) => setEmailCode(e.target.value.replace(/\D/g, ''))}
              placeholder="6 位数字"
              className={FIELD_INPUT}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleSendCode()}
              disabled={sendingCode || countdown > 0}
              className="h-11 shrink-0 whitespace-nowrap px-3 tabular-nums"
            >
              {sendingCode ? '发送中...' : countdown > 0 ? `${countdown}s 后重发` : '发送验证码'}
            </Button>
          </div>
        </div>
      )}

      <Button
        type="submit"
        variant="default"
        disabled={submitting}
        className="h-14 w-full rounded-2xl bg-[#3b6df1] text-base font-semibold text-white shadow-[0_18px_36px_rgba(59,109,241,0.30)] transition-all hover:bg-[#2f62eb] hover:shadow-[0_22px_42px_rgba(59,109,241,0.34)]"
      >
        {submitting ? '注册中...' : '创建账号'}
      </Button>

      <p className="text-center text-sm text-slate-500">
        已有账号？
        <Link href="/login" className="ml-1 font-semibold text-slate-900 hover:text-[#3c6df3]">
          立即登录
        </Link>
      </p>
    </form>
  );
}
