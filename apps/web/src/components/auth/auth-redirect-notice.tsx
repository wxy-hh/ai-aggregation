'use client';

import { useEffect } from 'react';
import { toast } from 'sonner';
import { consumeIdentityChangeNotice } from '@/lib/auth/identity-reload';

/**
 * 身份变化整页跳转后的中文提示挂载点：
 * 新页面挂载时读取 sessionStorage 中的一次性提示（读取即删），通过 sonner 展示一次。
 */
export function AuthRedirectNotice() {
  useEffect(() => {
    const message = consumeIdentityChangeNotice();
    if (message) {
      toast.info(message);
    }
  }, []);

  return null;
}
