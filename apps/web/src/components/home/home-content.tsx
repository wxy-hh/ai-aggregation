'use client';

import React, { useState, useCallback, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth-store';
import {
  Mic,
  MessageSquare,
  Image as ImageIcon,
  ArrowRight,
  Send,
  BookOpen,
  Video as VideoIcon,
  Wrench,
  FileText,
  FlaskConical,
  Clock,
} from 'lucide-react';
import { RecentCreationsSection } from '@/components/home/recent-creations-section';
import '@/styles/home-surface.css';

type HomeSurfaceIntensity = 'rich' | 'mist' | 'corner';

const SURFACE_STORAGE_KEY = 'ai-home-surface-intensity';

const INTENSITY_OPTIONS: { id: HomeSurfaceIntensity; label: string }[] = [
  { id: 'rich', label: '饱和参考' },
  { id: 'mist', label: '轻雾克制' },
  { id: 'corner', label: '顶角微融' },
];

/**
 * 灵感快捷选胶囊：text 为灵感文案，target 决定执行载体
 * chat → 对话页自动发送；knowledge → 知识库检索；image → 绘图页自动发起生成；video → 视频页
 */
const QUICK_TIPS = [
  { text: '帮我写一份工作总结大纲', target: 'chat', dotColor: '#5e84fb' },
  { text: '用通俗易懂的语言解释什么是大模型', target: 'chat', dotColor: '#347d5b' },
  { text: '画一只在星空中穿梭的银白机械鲸鱼', target: 'image', dotColor: '#d85289' },
] as const;

type FeatureVariant = 'mist-blue' | 'quiet-green' | 'soft-peach' | 'dusk-violet' | 'quiet-amber';

interface FeatureItem {
  href: string;
  pill: string;
  title: string;
  description: string;
  actionText: string;
  variant: FeatureVariant;
  wide?: boolean;
  icon: React.ComponentType<{ className?: string }>;
  metrics: { val: string; key: string }[];
}

const CORE_FEATURES: FeatureItem[] = [
  {
    href: '/chat?new=true',
    pill: '智能对话',
    title: '多模型深度对话',
    description: '支持单聊、多模型并行对比与 Agent 场景能力包，右侧联动独立产物工作台。',
    actionText: '新建对话 · 开启推理与协作',
    variant: 'mist-blue',
    wide: true,
    icon: MessageSquare,
    metrics: [
      { val: '3 大模型', key: 'DeepSeek / 豆包 / 星火' },
      { val: '并行对比', key: '同题多路响应' },
      { val: 'Agent 包', key: '深度调研 · 知识问答' },
    ],
  },
  {
    href: '/knowledge',
    pill: '知识资产中枢',
    title: '知识库与混合检索',
    description: '多格式文档自动切片，支持向量与词法双路召回调试，对话回答精准定位原文锚点。',
    actionText: '管理文档 · 调试检索命中',
    variant: 'quiet-green',
    wide: true,
    icon: BookOpen,
    metrics: [
      { val: '双路 RAG', key: '向量 + 词法融合' },
      { val: '切片溯源', key: '高亮原文定位' },
    ],
  },
  {
    href: '/image',
    pill: '灵感绘图',
    title: '文生图与风格画廊',
    description: '中文语义直出，内置多画派风格，出图可一键接力至对话继续细化。',
    actionText: '开始视觉创作',
    variant: 'soft-peach',
    icon: ImageIcon,
    metrics: [
      { val: 'Kolors', key: '中文原生渲染' },
      { val: '图生图', key: '支持视觉接力' },
    ],
  },
  {
    href: '/video',
    pill: '视频生成',
    title: '动态分镜演播间',
    description: '文字驱动短视频生成，配备时间轴缩略图序列与沉浸式预览控制。',
    actionText: '进入视频工作台',
    variant: 'dusk-violet',
    icon: VideoIcon,
    metrics: [
      { val: '文生视频', key: '镜头运动控制' },
      { val: '时间轴', key: '逐帧预览导出' },
    ],
  },
  {
    href: '/voice',
    pill: '语音转写',
    title: '录音与会议纪要',
    description: '高精语音转文字与分角色提炼，转写段落可直接接力到对话生成总结。',
    actionText: '立即录音或上传',
    variant: 'quiet-amber',
    icon: Mic,
    metrics: [
      { val: '实时波形', key: '录音 / 音频上传' },
      { val: '一键接力', key: '转写直达对话' },
    ],
  },
];

const UTILITY_LINKS = [
  { href: '/tools', label: '我的工具（Webhook / MCP）', icon: Wrench },
  { href: '/resume', label: '简历制作', icon: FileText },
  { href: '/labs', label: '多模态实验室', icon: FlaskConical },
  { href: '/history', label: '全部历史记录', icon: Clock },
] as const;

function readInitialIntensity(): HomeSurfaceIntensity {
  if (typeof window === 'undefined') return 'mist';
  try {
    const saved = window.localStorage.getItem(SURFACE_STORAGE_KEY);
    if (saved === 'rich' || saved === 'mist' || saved === 'corner') {
      return saved;
    }
  } catch {
    // 忽略隐私模式或存储受限
  }
  return 'mist';
}

/**
 * 首页工作台主内容组件
 * 遵循 DESIGN.md 与 Operate 模式：
 * 1. 支持「饱和参考 / 轻雾克制 / 顶角微融」三档材质与整页极光背景丝滑联动（localStorage 记忆）；
 * 2. 顶部即时 Prompt 启动舱直达对话与专项模块，底部衔接统一最近创作；
 * 3. 五大核心模态（对话/知识库/绘图/视频/语音，排除命理）采用 2+3 响应式卡片骨架与本色弥散 hover；
 * 4. 移动端优先适配：单列呼吸节奏、≥44px 触控热区、无嵌套滚动容器。
 */
export function HomeContent() {
  const router = useRouter();
  const user = useAuthStore((state) => state.user);

  const [promptText, setPromptText] = useState('');
  const [intensity, setIntensity] = useState<HomeSurfaceIntensity>('mist');

  const intensityIndex = useMemo(() => {
    const idx = INTENSITY_OPTIONS.findIndex((opt) => opt.id === intensity);
    return idx >= 0 ? idx : 1;
  }, [intensity]);

  useEffect(() => {
    setIntensity(readInitialIntensity());
  }, []);

  const handleSelectIntensity = useCallback((next: HomeSurfaceIntensity) => {
    setIntensity(next);
    try {
      window.localStorage.setItem(SURFACE_STORAGE_KEY, next);
    } catch {
      // 忽略写入受限
    }
  }, []);

  const greeting = useMemo(() => {
    const hour = new Date().getHours();
    if (hour < 6) return '夜深了';
    if (hour < 12) return '早上好';
    if (hour < 18) return '下午好';
    return '晚上好';
  }, []);

  const displayName = user?.name || user?.username || '创作者';

  const handleSendPrompt = useCallback(
    (textToSend?: string) => {
      const finalPrompt = (textToSend || promptText).trim();
      if (!finalPrompt) return;
      router.push(`/chat?new=true&prompt=${encodeURIComponent(finalPrompt)}`);
    },
    [promptText, router]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSendPrompt();
      }
    },
    [handleSendPrompt]
  );

  const handleQuickTip = useCallback(
    (tip: (typeof QUICK_TIPS)[number]) => {
      if (tip.target === 'image') {
        router.push(`/image?prompt=${encodeURIComponent(tip.text)}`);
        return;
      }
      handleSendPrompt(tip.text);
    },
    [router, handleSendPrompt]
  );

  return (
    <div
      data-home-intensity={intensity}
      className="home-surface-shell relative flex min-h-full w-full flex-col text-slate-900 dark:text-slate-100 lg:h-full lg:overflow-y-auto custom-scrollbar font-sans"
    >
      {/* 三层叠加极光底：随三档材质交叉淡入，桌面端延伸至左侧悬浮玻璃导航下方 */}
      <div className="home-ambient-bg" aria-hidden="true">
        <div className="home-ambient-layer home-ambient-layer--rich" />
        <div className="home-ambient-layer home-ambient-layer--mist" />
        <div className="home-ambient-layer home-ambient-layer--corner" />
      </div>

      <section aria-label="核心工作区" className="relative z-10 flex-1">
        <div className="mx-auto max-w-[1360px] space-y-6 px-4 py-4 sm:px-6 sm:py-6 lg:space-y-8 lg:px-8 lg:py-8">
          {/* 1. 即时 Prompt 启动舱 */}
          <div className="home-command-dock rounded-[24px] border border-white/70 bg-white/80 p-4 shadow-[0_10px_30px_-12px_rgba(15,23,42,0.08)] backdrop-blur-xl backdrop-saturate-150 dark:border-white/10 dark:bg-slate-900/75 dark:shadow-none sm:rounded-[28px] sm:p-6 lg:p-7">
            <div className="relative z-10 mb-4 flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
              <div>
                <h1 className="font-heading text-xl font-extrabold tracking-tight text-slate-900 dark:text-white sm:text-2xl lg:text-[28px]">
                  {greeting}，{displayName}
                </h1>
                <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-[#a6aed2] sm:text-sm">
                  DeepSeek · 火山豆包 · 讯飞星火已就绪，输入灵感即可开启单聊、检索或视觉接力
                </p>
              </div>

              <div className="hidden shrink-0 items-center gap-2 md:flex">
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-200/70 bg-emerald-50/90 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:border-emerald-800/40 dark:bg-emerald-950/40 dark:text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  服务就绪
                </span>
                <span className="whitespace-nowrap rounded-full border border-slate-200/70 bg-slate-50/90 px-2.5 py-1 text-xs font-medium text-slate-600 dark:border-white/10 dark:bg-slate-800/70 dark:text-[#a6aed2]">
                  多模型 · RAG · MCP
                </span>
              </div>
            </div>

            <div className="chat-composer-box relative z-10 rounded-2xl p-2.5 sm:p-3.5">
              <textarea
                rows={2}
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="在此输入您的灵感、提问或任务需求（按 Enter 立即发起，Shift+Enter 换行）..."
                className="w-full resize-none bg-transparent px-1 text-sm leading-relaxed text-slate-800 outline-none placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-[#828bb0] sm:text-base"
              />

              <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-200/60 pt-2.5 dark:border-slate-800/70 sm:flex-wrap">
                <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto hide-scrollbar sm:flex-wrap sm:gap-2 sm:overflow-visible">
                  {QUICK_TIPS.map((tip) => (
                    <button
                      key={tip.text}
                      type="button"
                      onClick={() => handleQuickTip(tip)}
                      className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-slate-200/80 bg-white px-3 py-1.5 text-xs text-slate-600 transition-[transform,border-color,color] duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary active:scale-[0.97] dark:border-slate-700/70 dark:bg-slate-800/90 dark:text-slate-300 [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:hover:border-primary/50 [@media(hover:hover)_and_(pointer:fine)]:hover:text-slate-900 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-white sm:min-h-[32px]"
                    >
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: tip.dotColor }}
                        aria-hidden="true"
                      />
                      <span>{tip.text}</span>
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => handleSendPrompt()}
                  disabled={!promptText.trim()}
                  aria-label="发起创作"
                  className={cn(
                    'relative inline-flex h-10 w-10 shrink-0 items-center justify-center gap-2 rounded-full text-sm font-semibold text-white shadow-[0_10px_24px_-8px_rgba(94,132,251,0.48)] transition-[transform,opacity,box-shadow] duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 after:absolute after:-inset-1 after:content-[\"\"] sm:h-auto sm:min-h-[40px] sm:w-auto sm:px-5 sm:after:inset-0',
                    'bg-gradient-to-r from-[#5e84fb] to-[#7d91ff] active:scale-[0.97]',
                    '[@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-[0_12px_28px_-6px_rgba(94,132,251,0.58)]',
                    'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:translate-y-0 disabled:active:scale-100'
                  )}
                >
                  <span className="hidden sm:inline">发起创作</span>
                  <Send className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* 2. 核心生产力空间（三档材质切换 + 2+3 响应式卡片网格） */}
          <div>
            <div className="mb-3.5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-baseline gap-2.5">
                <h2 className="font-heading text-base font-bold text-slate-900 dark:text-white sm:text-lg">
                  核心生产力空间
                </h2>
                <span className="text-xs text-slate-500 dark:text-[#828bb0]">
                  选择专项工具开启深层次处理
                </span>
              </div>

              {/* 三档材质切换器：浅瓷白浮起滑块 + 纯 transform 位移，移动端均分 ≥40px 触控热区 */}
              <div
                role="radiogroup"
                aria-label="首页材质风格切换"
                data-testid="home-intensity-switcher"
                className="relative grid w-full grid-cols-3 rounded-full border border-slate-200/80 bg-slate-100/85 p-1 shadow-xs backdrop-blur-md dark:border-white/10 dark:bg-slate-900/80 sm:w-[252px]"
              >
                <span
                  aria-hidden="true"
                  data-testid="home-intensity-thumb"
                  style={{ transform: `translateX(${intensityIndex * 100}%)` }}
                  className="pointer-events-none absolute inset-y-1 left-1 w-[calc((100%-8px)/3)] rounded-full bg-white shadow-[0_2px_8px_-2px_rgba(15,23,42,0.14),0_1px_2px_rgba(15,23,42,0.06)] ring-1 ring-slate-200/70 transition-transform duration-[220ms] [transition-timing-function:var(--ease-in-out,cubic-bezier(0.4,0,0.2,1))] dark:bg-slate-800 dark:ring-white/15"
                />
                {INTENSITY_OPTIONS.map((opt) => {
                  const active = intensity === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => handleSelectIntensity(opt.id)}
                      className={cn(
                        'relative z-10 min-h-[40px] rounded-full px-3 text-xs font-medium transition-[color,transform] duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary active:scale-[0.97] sm:min-h-[32px] sm:px-2.5',
                        active
                          ? 'font-semibold text-slate-900 dark:text-white'
                          : 'text-slate-500 dark:text-[#a6aed2] [@media(hover:hover)_and_(pointer:fine)]:hover:text-slate-900 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-white'
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div
              data-testid="home-feature-grid"
              className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 sm:gap-4 lg:grid-cols-6 lg:gap-[18px]"
            >
              {CORE_FEATURES.map((item, idx) => (
                <FeatureCard
                  key={item.href}
                  item={item}
                  className={cn(
                    item.wide ? 'lg:col-span-3' : 'lg:col-span-2',
                    // 平板双列下第 5 张占满两列，避免末尾落单
                    idx === CORE_FEATURES.length - 1 && 'sm:col-span-2 lg:col-span-2'
                  )}
                />
              ))}
            </div>

            {/* 轻量扩展入口条：我的工具 / 简历制作 / 多模态实验室 / 全部历史 */}
            <div className="mt-4 flex flex-col gap-2.5 rounded-2xl border border-slate-200/70 bg-white/75 px-3.5 py-3 backdrop-blur-md dark:border-white/10 dark:bg-slate-900/65 sm:flex-row sm:items-center sm:justify-between sm:px-4">
              <span className="text-xs font-semibold text-slate-600 dark:text-[#a6aed2] sm:text-sm">
                扩展与专项工具
              </span>
              <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
                {UTILITY_LINKS.map((link) => {
                  const Icon = link.icon;
                  return (
                    <Link
                      key={link.href}
                      href={link.href}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-200/80 bg-white px-3 text-xs font-medium text-slate-600 transition-[transform,border-color,color] duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary active:scale-[0.97] dark:border-white/10 dark:bg-slate-800/80 dark:text-slate-300 [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:hover:border-primary/45 [@media(hover:hover)_and_(pointer:fine)]:hover:text-slate-900 dark:[@media(hover:hover)_and_(pointer:fine)]:hover:text-white sm:min-h-[36px] sm:justify-start sm:rounded-full sm:px-3.5"
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{link.label}</span>
                    </Link>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 3. 最近创作成果流水线 */}
          <RecentCreationsSection className="pt-1 pb-8 lg:pb-4" />
        </div>
      </section>
    </div>
  );
}

function FeatureCard({ item, className }: { item: FeatureItem; className?: string }) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      className={cn(
        'home-gradient-card group flex min-h-[156px] flex-col justify-between rounded-[22px] p-4 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 sm:min-h-[258px] sm:rounded-[28px] sm:p-5 lg:min-h-[276px] lg:rounded-[32px] lg:p-6',
        `home-card-${item.variant}`,
        className
      )}
    >
      {/* 顶部标签与渐变徽章 */}
      <div className="relative z-10">
        <div className="mb-3 flex items-center justify-between gap-3 sm:mb-4">
          <span className="home-card-pill inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold">
            {item.pill}
          </span>
          <span
            className={cn(
              'flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white shadow-[0_6px_16px_-4px_rgba(15,23,42,0.18)] transition-transform duration-200 ease-out-expo [@media(hover:hover)_and_(pointer:fine)]:group-hover:scale-105',
              `home-card-orb-${item.variant}`
            )}
            aria-hidden="true"
          >
            <Icon className="h-4 w-4" />
          </span>
        </div>

        <h3
          className={cn(
            'home-card-title font-heading font-extrabold tracking-tight leading-snug',
            item.wide ? 'text-xl sm:text-2xl' : 'text-lg sm:text-[21px]'
          )}
        >
          {item.title}
        </h3>
        <p className="home-card-desc mt-1.5 line-clamp-2 max-w-[34ch] text-xs leading-relaxed sm:mt-2 sm:text-[13.5px]">
          {item.description}
        </p>
      </div>

      {/* 底部参数与玻璃动作条 */}
      <div className="relative z-10 mt-4 sm:mt-5">
        <div className="home-card-metrics hidden flex-wrap items-center gap-x-5 gap-y-2 border-t pt-3 sm:flex">
          {item.metrics.map((metric) => (
            <div key={metric.val}>
              <span className="home-metric-val block text-sm font-bold tabular-nums">
                {metric.val}
              </span>
              <span className="home-metric-key mt-0.5 block text-xs">{metric.key}</span>
            </div>
          ))}
        </div>

        <div className="home-card-action-bar mt-3 flex min-h-[44px] items-center justify-between gap-3 rounded-2xl border py-1.5 pr-1.5 pl-4 text-xs font-semibold transition-[background-color,border-color] duration-fast sm:mt-4 sm:min-h-[48px] sm:text-[13px]">
          <span className="truncate">{item.actionText}</span>
          <span
            className="home-card-arrow flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-transform duration-200 ease-out-expo [@media(hover:hover)_and_(pointer:fine)]:group-hover:translate-x-0.5 sm:h-9 sm:w-9"
            aria-hidden="true"
          >
            <ArrowRight className="h-4 w-4" />
          </span>
        </div>
      </div>
    </Link>
  );
}
