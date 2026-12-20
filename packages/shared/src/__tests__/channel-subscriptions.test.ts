import { describe, expect, it } from 'vitest';
import {
  CHANNEL_SUBSCRIPTION_AUTO_PAUSE_FAILURES,
  CHANNEL_SUBSCRIPTION_DEFAULT_TIMEZONE,
  CHANNEL_SUBSCRIPTION_MAX_PER_USER,
  computeNextSubscriptionRunAt,
  createChannelSubscriptionSchema,
  deriveSubscriptionTitle,
  formatSubscriptionScheduleLabel,
  parseNaturalSubscriptionCommand,
  updateChannelSubscriptionSchema,
} from '../channels';

describe('飞书定时简报契约、东八区排期与自然语言解析', () => {
  it('暴露克制边界常量与人类可读周期标签', () => {
    expect(CHANNEL_SUBSCRIPTION_MAX_PER_USER).toBe(5);
    expect(CHANNEL_SUBSCRIPTION_AUTO_PAUSE_FAILURES).toBe(3);
    expect(CHANNEL_SUBSCRIPTION_DEFAULT_TIMEZONE).toBe('Asia/Shanghai');

    expect(formatSubscriptionScheduleLabel({ frequency: 'daily', hour: 9, minute: 0 })).toBe(
      '每天 09:00'
    );
    expect(formatSubscriptionScheduleLabel({ frequency: 'weekdays', hour: 8, minute: 30 })).toBe(
      '每个工作日 08:30'
    );
    expect(
      formatSubscriptionScheduleLabel({ frequency: 'weekly', dayOfWeek: 5, hour: 17, minute: 5 })
    ).toBe('每周五 17:05');
    expect(
      formatSubscriptionScheduleLabel({ frequency: 'weekly', dayOfWeek: 0, hour: 23, minute: 59 })
    ).toBe('每周日 23:59');
  });

  it('东八区排期算法准确处理当日未到/已过、跨日及跳过周末', () => {
    // 2026-12-18 是周五（东八区 08:30 = UTC 00:30）
    const fridayMorning = new Date('2026-12-18T00:30:00.000Z');
    const sameDayNext = computeNextSubscriptionRunAt(
      { frequency: 'daily', hour: 9, minute: 0 },
      fridayMorning
    );
    expect(sameDayNext.toISOString()).toBe('2026-12-18T01:00:00.000Z');

    // 若当日 09:00 已过（东八区 10:00 = UTC 02:00），daily 推进到周六，weekdays 跳过周末到下周一
    const fridayLate = new Date('2026-12-18T02:00:00.000Z');
    expect(
      computeNextSubscriptionRunAt({ frequency: 'daily', hour: 9, minute: 0 }, fridayLate).toISOString()
    ).toBe('2026-12-19T01:00:00.000Z');
    expect(
      computeNextSubscriptionRunAt(
        { frequency: 'weekdays', hour: 9, minute: 0 },
        fridayLate
      ).toISOString()
    ).toBe('2026-12-21T01:00:00.000Z');

    // weekly 周五 17:00 在周五 17:00 整点触发后，必须严格推进到下周五
    const fridayExact17 = new Date('2026-12-18T09:00:00.000Z');
    expect(
      computeNextSubscriptionRunAt(
        { frequency: 'weekly', dayOfWeek: 5, hour: 17, minute: 0 },
        fridayExact17
      ).toISOString()
    ).toBe('2026-12-25T09:00:00.000Z');
  });

  it('自然语言解析覆盖列表/创建/管理/超频拒绝，且绝不误拦截普通写作对话', () => {
    expect(parseNaturalSubscriptionCommand('我的订阅')).toEqual({ kind: 'list' });
    expect(parseNaturalSubscriptionCommand('查看订阅！')).toEqual({ kind: 'list' });

    expect(parseNaturalSubscriptionCommand('暂停订阅 第2个')).toEqual({
      kind: 'pause',
      targetQuery: '第2个',
      targetIndex: 2,
    });
    expect(parseNaturalSubscriptionCommand('恢复订阅 周五复盘')).toEqual({
      kind: 'resume',
      targetQuery: '周五复盘',
      targetIndex: null,
    });
    expect(parseNaturalSubscriptionCommand('删除订阅 #1')).toEqual({
      kind: 'delete',
      targetQuery: '#1',
      targetIndex: 1,
    });
    expect(parseNaturalSubscriptionCommand('立即执行订阅 竞品追踪')).toEqual({
      kind: 'run_now',
      targetQuery: '竞品追踪',
      targetIndex: null,
    });

    // 创建：每天 / 每个工作日 / 每周五下午5点 / 8点半
    const daily = parseNaturalSubscriptionCommand('每天 09:00 追踪 AI 行业重要新闻并给三条判断');
    expect(daily).toMatchObject({
      kind: 'create',
      frequency: 'daily',
      dayOfWeek: null,
      hour: 9,
      minute: 0,
    });

    const weekdays = parseNaturalSubscriptionCommand('每个工作日 8点半 汇总知识库待办清单');
    expect(weekdays).toMatchObject({
      kind: 'create',
      frequency: 'weekdays',
      hour: 8,
      minute: 30,
    });

    const weekly = parseNaturalSubscriptionCommand(
      '每周五 下午5点 汇总我本周入库的资料和工作台产出并推给我'
    );
    expect(weekly).toMatchObject({
      kind: 'create',
      frequency: 'weekly',
      dayOfWeek: 5,
      hour: 17,
      minute: 0,
    });

    // 高频分钟/小时拦截
    const hourly = parseNaturalSubscriptionCommand('每小时 定时汇总一次竞品动态推给我');
    expect(hourly?.kind).toBe('rejected_frequency');
    const everyTenMin = parseNaturalSubscriptionCommand('每隔 10 分钟给我发一条订阅提醒');
    expect(everyTenMin?.kind).toBe('rejected_frequency');

    // 普通对话误触发守卫（回归用例）
    expect(parseNaturalSubscriptionCommand('帮我写一份周五项目周报')).toBeNull();
    expect(parseNaturalSubscriptionCommand('帮我写一封明天请假半天的邮件')).toBeNull();
    expect(parseNaturalSubscriptionCommand('给我生成一份每周复盘模板')).toBeNull();
    expect(deriveSubscriptionTitle('帮我汇总本周入库资料并推给我')).toBe('汇总本周入库资料');
  });

  it('Zod 创建与更新校验支持自然语言或结构化二选一，并拒绝空更新', () => {
    expect(
      createChannelSubscriptionSchema.safeParse({
        naturalText: '每天 09:00 推送 AI 早报',
      }).success
    ).toBe(true);

    expect(
      createChannelSubscriptionSchema.safeParse({
        prompt: '追踪竞品价格变化并输出对比卡片',
        frequency: 'weekdays',
        hour: 9,
        minute: 30,
      }).success
    ).toBe(true);

    expect(createChannelSubscriptionSchema.safeParse({}).success).toBe(false);
    expect(updateChannelSubscriptionSchema.safeParse({}).success).toBe(false);
    expect(
      updateChannelSubscriptionSchema.safeParse({
        status: 'paused',
      }).success
    ).toBe(true);
  });
});
