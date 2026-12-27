import type { ExternalDraft, QueuedQuestion } from './ai-copilot-conversation';

/** 追问面板聚焦某一步大运时的上下文 */
export type DestinyCopilotDecadeFocus = {
  decadeName: string;
  /** 展示用，如「丙寅大运 · 24-33岁」 */
  label: string;
};

export type DestinyCopilotLaunch = {
  focus?: DestinyCopilotDecadeFocus | null;
  queuedQuestion?: QueuedQuestion | null;
  /** 跨模态接力预填：仅入输入框，绝不自动发送 */
  externalDraft?: ExternalDraft | null;
};

/** 生成「追问这一步大运」的默认问题 */
export function buildDecadeFortuneAskQuestion(decade: {
  name: string;
  startAge: number;
  endAge: number;
}): string {
  return `请围绕【${decade.name}大运】（${decade.startAge}-${decade.endAge}岁）结合我的命盘讲这十年的生活与做事主题，并分别给出前五年、后五年各一条可执行建议。`;
}
