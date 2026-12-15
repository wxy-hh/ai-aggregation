import { NextRequest } from 'next/server';
import { completeOAuthCallback, wechatOAuthAdapter } from '@/lib/auth/oauth-flow';

export async function GET(req: NextRequest) {
  return completeOAuthCallback(req, wechatOAuthAdapter);
}
