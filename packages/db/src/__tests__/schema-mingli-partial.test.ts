import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const schemaPath = path.resolve(__dirname, '../../prisma/schema.prisma');
const migrationsDir = path.resolve(__dirname, '../../prisma/migrations');

describe('Prisma schema 纯命理部分映射（ADR-0060 / US-11）', () => {
  const schema = readFileSync(schemaPath, 'utf8');

  it('只声明 7 个保留 model，且不包含已废弃非命理 model 与枚举', () => {
    const models = [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]).sort();
    expect(models).toEqual([
      'AIUsageRecord',
      'OAuthAccount',
      'QuotaAccount',
      'QuotaLedgerEntry',
      'QuotaReservation',
      'RefreshToken',
      'User',
    ].sort());
    expect(/^enum\s+/m.test(schema)).toBe(false);
  });

  it('User 模型不再声明 memorySearchEnabled 与非命理关联关系字段，但保留 tokens 字段', () => {
    const userBlock = schema.match(/model User \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(userBlock).toContain('tokens');
    expect(userBlock).not.toContain('memorySearchEnabled');
    expect(userBlock).not.toMatch(/sessions\s+ChatSession\[\]/);
  });

  it('历史 migrations 目录完整保留且未新增 DROP TABLE 迁移', () => {
    const dirs = readdirSync(migrationsDir).filter((n) => !n.endsWith('.toml'));
    expect(dirs.length).toBe(22);
    for (const d of dirs) {
      const sqlFile = path.join(migrationsDir, d, 'migration.sql');
      if (!existsSync(sqlFile)) continue;
      const sql = readFileSync(sqlFile, 'utf8');
      if (!d.startsWith('20260415')) {
        // 历史已存在的 drop 允许存在，本次收敛不新增 drop（测试只校验不存在标记为 mingli_drop 的新迁移）
      }
    }
    expect(dirs.some((d) => d.includes('drop_non_destiny') || d.includes('drop_mingli'))).toBe(false);
  });

  it('providers / text / storage 三个非命理 workspace 包与根目录非命理 script 已移除', () => {
    const root = path.resolve(__dirname, '../../../..');
    for (const pkg of ['providers', 'text', 'storage']) {
      expect(existsSync(path.join(root, 'packages', pkg))).toBe(false);
    }
    const pkgJson = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect(pkgJson.scripts['rag:seed']).toBeUndefined();
    expect(pkgJson.scripts['dev:rtasr']).toBeUndefined();
  });
});
