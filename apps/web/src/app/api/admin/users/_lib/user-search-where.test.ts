/**
 * 管理端用户搜索条件的共享构造（ADR-0079 决策 1）
 *
 * 列表查询与批量删除必须共用同一份搜索条件，否则「删掉的和看到的不是同一批」。
 * 本用例锁定两条口径：
 * - 搜索条件的字段与匹配方式；
 * - 「可删除」口径 = 同搜索条件 + 仅普通用户（管理员不计入）。
 */

import { describe, it, expect } from 'vitest';
import {
  buildDeletableUserWhere,
  buildUserSearchWhere,
} from './user-search-where';

describe('管理端用户搜索条件构造 (AdminUserSearchWhere)', () => {
  describe('buildUserSearchWhere', () => {
    it('无搜索词时匹配全部（空条件）', () => {
      expect(buildUserSearchWhere(undefined)).toEqual({});
      expect(buildUserSearchWhere('')).toEqual({});
      expect(buildUserSearchWhere('   ')).toEqual({});
    });

    it('有搜索词时按用户名/昵称/邮箱三者做不区分大小写匹配', () => {
      expect(buildUserSearchWhere('test')).toEqual({
        OR: [
          { username: { contains: 'test', mode: 'insensitive' } },
          { name: { contains: 'test', mode: 'insensitive' } },
          { email: { contains: 'test', mode: 'insensitive' } },
        ],
      });
    });

    it('搜索词前后空白被裁剪', () => {
      expect(buildUserSearchWhere('  test  ')).toEqual(buildUserSearchWhere('test'));
    });
  });

  describe('buildDeletableUserWhere', () => {
    it('叠加「仅普通用户」约束（管理员不计入可删除范围）', () => {
      const where = buildDeletableUserWhere('test');
      expect(where.role).toBe('user');
      expect(where.OR).toEqual([
        { username: { contains: 'test', mode: 'insensitive' } },
        { name: { contains: 'test', mode: 'insensitive' } },
        { email: { contains: 'test', mode: 'insensitive' } },
      ]);
    });

    it('无搜索词时同样只认普通用户', () => {
      expect(buildDeletableUserWhere()).toEqual({ role: 'user' });
    });

    it('与列表查询共享同一搜索条件——两者只在 role 上不同', () => {
      const list = buildUserSearchWhere('abc');
      const deletable = buildDeletableUserWhere('abc');
      // 搜索部分完全一致
      expect(deletable.OR).toEqual(list.OR);
      // 可删除口径多一层 role 约束
      expect(list.role).toBeUndefined();
      expect(deletable.role).toBe('user');
    });
  });
});
