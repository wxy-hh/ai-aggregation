/**
 * 管理端用户查询的共享搜索条件（ADR-0079 决策 1）
 *
 * 列表查询与批量删除必须使用**同一份**搜索条件构造，否则会出现
 * 「删掉的和看到的不是同一批」的数据事故：批量按搜索条件删除时，
 * 若条件与列表不一致，删除范围会偏离管理员在界面上确认的范围。
 */

import type { Prisma } from '@repo/db';

/**
 * 构造用户搜索的 where 条件。
 *
 * - 无搜索词时返回空对象（匹配全部）；
 * - 有搜索词时按用户名 / 昵称 / 邮箱三者做不区分大小写的模糊匹配。
 *
 * @param search 搜索关键词；空字符串或 undefined 视为无搜索
 */
export function buildUserSearchWhere(
  search?: string
): Prisma.UserWhereInput {
  const keyword = search?.trim();
  if (!keyword) return {};
  return {
    OR: [
      { username: { contains: keyword, mode: 'insensitive' } },
      { name: { contains: keyword, mode: 'insensitive' } },
      { email: { contains: keyword, mode: 'insensitive' } },
    ],
  };
}

/**
 * 构造「可删除用户」的 where 条件：共享同一搜索条件，并叠加「仅普通用户」约束。
 *
 * 该条件是管理端删除的**唯一合法口径**——管理员账号不计入可删除范围，
 * 因此界面上的「可删除 N 个」与实际删除量始终一致。
 *
 * @param search 搜索关键词
 */
export function buildDeletableUserWhere(
  search?: string
): Prisma.UserWhereInput {
  return { ...buildUserSearchWhere(search), role: 'user' };
}
