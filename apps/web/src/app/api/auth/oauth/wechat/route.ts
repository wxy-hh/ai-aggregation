import { NextRequest } from 'next/server';
import { startOAuthAuthorization, wechatOAuthAdapter } from '@/lib/auth/oauth-flow';

export async function GET(req: NextRequest) {
  return startOAuthAuthorization(req, wechatOAuthAdapter);
}
