import process from 'node:process';

/**
 * 奇门首屏同步零 AI 接口自检（ADR-0094）：
 * 单次 POST /api/destiny/qimen/analyze/start，同步断言返回完整盘面与三分区，不做轮询。
 * 本地鉴权：通过环境变量 QIMEN_CHECK_COOKIE（如 "accessToken=..."）传入已登录会话 Cookie。
 */
const BASE_URL = process.env.QIMEN_CHECK_BASE_URL || 'http://localhost:3030';
const COOKIE = process.env.QIMEN_CHECK_COOKIE || '';

const payload = {
  context: {
    datetime: '2000-02-04 20:45',
    location: '成都市',
    longitude: 104.07,
    timezone: 'Asia/Shanghai',
    juMethod: 'chaibu',
  },
  question: {
    category: 'career',
    description: '我想判断近期是否适合换工作，以及该怎么安排推进节奏。',
    outputLength: 'brief',
  },
};

async function main() {
  console.log(`开始自检奇门同步零 AI 链路: ${BASE_URL}`);

  const response = await fetch(`${BASE_URL}/api/destiny/qimen/analyze/start`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(COOKIE ? { Cookie: COOKIE } : {}),
    },
    body: JSON.stringify(payload),
  });
  const json = await response.json();

  if (!response.ok || json.success !== true) {
    console.error('自检失败（HTTP ' + response.status + '）:', JSON.stringify(json));
    process.exit(1);
  }

  const base = json.baseResult;
  const sections = json.sections;
  const ok =
    base &&
    base.schemaVersion === 2 &&
    base.stance &&
    typeof base.stance.label === 'string' &&
    Array.isArray(base.stance.reasons) &&
    base.stance.reasons.length === 3 &&
    Array.isArray(base.board) &&
    base.board.length === 9 &&
    sections &&
    sections.strategyOverview &&
    Array.isArray(sections.timingWindows) &&
    sections.timingWindows.length === 2 &&
    typeof sections.chartSummary === 'string';

  if (!ok) {
    console.error('响应结构不符合奇门零 AI 同步契约:', JSON.stringify(json).slice(0, 500));
    process.exit(1);
  }

  console.log(`自检通过：${base.chartTitle}，三档态势「${base.stance.label}」，时间窗口 ${sections.timingWindows.length} 个（0 模型调用）。`);
}

main().catch((err) => {
  console.error('自检异常:', err);
  process.exit(1);
});
