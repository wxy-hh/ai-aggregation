/**
 * 知识库持久化配图认证读取路由 (ADR-0053 / 方案 3)
 *
 * 接口契约：
 * - GET /api/knowledge-bases/assets?key=docs/{userId}/.../assets/img-1-hash.png
 *   - 强制鉴权并校验 key 仅归属当前登录用户（禁止路径穿越与跨用户访问）；
 *   - 按真实扩展名返回图片 Content-Type 与 X-Content-Type-Options: nosniff；
 *   - 不存在或已被删除统一返回 404。
 */

import { NextRequest, NextResponse } from 'next/server';
import { createStorageProvider } from '@repo/storage';
import { parseOwnedDocumentAssetKey, type DocumentAssetExt } from '@repo/shared';
import { getCurrentUser } from '@/lib/auth/get-current-user';
import { AuthError } from '@/lib/auth/errors';
import { ApiError, handleAuthError } from '@/lib/api/responses';

const ASSET_MIME_BY_EXT: Readonly<Record<DocumentAssetExt, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

export async function GET(req: NextRequest) {
  try {
    const user = await getCurrentUser(req);
    const rawKey = req.nextUrl.searchParams.get('key');
    const parsed = parseOwnedDocumentAssetKey(rawKey, user.id);

    if (!parsed.ok) {
      return ApiError.notFound('图片资源不存在');
    }

    const storage = createStorageProvider();
    let bytes: Buffer;
    try {
      bytes = await storage.download(parsed.key);
    } catch {
      return ApiError.notFound('图片资源不存在或已被清理');
    }

    return new NextResponse(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': ASSET_MIME_BY_EXT[parsed.ext],
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return handleAuthError(error);
    }
    console.error('[knowledge-bases/assets] 读取文档配图失败:', error);
    return ApiError.internalError('读取图片失败，请稍后重试');
  }
}
