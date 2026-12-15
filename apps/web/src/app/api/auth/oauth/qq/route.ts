import { NextRequest } from 'next/server';
import { qqOAuthAdapter, startOAuthAuthorization } from '@/lib/auth/oauth-flow';

export async function GET(req: NextRequest) {
  return startOAuthAuthorization(req, qqOAuthAdapter);
}
