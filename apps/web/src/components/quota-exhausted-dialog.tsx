'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

/** 命理额度不足提示弹框：监听全局额度不足事件并引导用户查看配额明细。 */
export function QuotaExhaustedDialog() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const handleQuotaExhausted = () => setOpen(true);
    window.addEventListener('quota-exhausted', handleQuotaExhausted);
    return () => window.removeEventListener('quota-exhausted', handleQuotaExhausted);
  }, []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-md" overlayClassName="bg-slate-950/50 backdrop-blur-md">
        <DialogHeader>
          <DialogTitle>命理额度不足</DialogTitle>
          <DialogDescription className="pt-2 leading-relaxed">
            当前命理额度不足，暂时无法发起新的命理解读或顾问追问。您可以继续查看已有命理档案，或前往个人中心查看配额明细。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={() => setOpen(false)}>
            我知道了
          </Button>
          <Button asChild onClick={() => setOpen(false)}>
            <Link href="/profile">查看我的额度</Link>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
