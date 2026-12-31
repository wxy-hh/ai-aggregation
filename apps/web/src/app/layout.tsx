import type { Metadata, Viewport } from 'next';
import './globals.css';
import '@/styles/scrollbar.css';
import 'highlight.js/styles/github-dark.css';
import { ThemeInitializer } from '@/components/theme/theme-initializer';
import { QueryProvider } from '@/components/providers/query-provider';
import { ConversationOrchestratorMount } from '@/components/providers/conversation-orchestrator-mount';
import { Toaster } from '@/components/ui/toaster';
import { QuotaExhaustedDialog } from '@/components/quota-exhausted-dialog';
import { AuthRedirectNotice } from '@/components/auth/auth-redirect-notice';

// 构建时间：通过环境变量注入，用于控制台输出判断更新是否成功
const BUILD_TIME = process.env.BUILD_TIME || 'unknown';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#020617' },
  ],
};

export const metadata: Metadata = {
  title: 'AI 聚合平台',
  description: '多模型 AI 聚合服务平台',
  icons: {
    icon: [{ url: '/favicon.svg', type: 'image/svg+xml' }],
    shortcut: '/favicon.svg',
    apple: '/favicon.svg',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `
              // 构建时间输出：用于判断线上环境是否更新成功
              // 格式：年/月/日 时:分
              console.log('%c[Build Time] ${BUILD_TIME}', 'color: #22c55e; font-weight: bold; font-size: 14px;');

              try {
                // 读取 Zustand 存储的设置
                const storedSettings = localStorage.getItem('ai-app-settings');
                let theme = 'light';

                if (storedSettings) {
                  const parsed = JSON.parse(storedSettings);
                  // 优先使用 resolvedTheme，如果是 system 则回退到系统偏好
                  theme = parsed.state?.resolvedTheme || 'light';
                  if (parsed.state?.theme === 'system') {
                    theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
                  }
                } else {
                  // 回退到旧的 key 或系统偏好
                  theme = localStorage.getItem('theme') ||
                    (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
                }

                if (theme === 'dark') {
                  document.documentElement.classList.add('dark');
                } else {
                  document.documentElement.classList.remove('dark');
                }
              } catch (e) {}
            `,
          }}
        />
      </head>
      <body className="font-sans antialiased" suppressHydrationWarning>
        <ThemeInitializer />
        <ConversationOrchestratorMount />
        <QueryProvider>
          {children}
          <QuotaExhaustedDialog />
        </QueryProvider>
        <Toaster />
        <AuthRedirectNotice />
      </body>
    </html>
  );
}
