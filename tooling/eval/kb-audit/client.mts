import {
  attachAgentRunWithReconnect,
  consumeChatResponse,
  resumeAgentRun,
} from '../../../apps/web/src/lib/utils/chat-stream';

const scenario = new URLSearchParams(location.search).get('case');
const statusLine = document.querySelector('[role=status]');
const answer = document.querySelector('#answer');
function show(text: string) {
  statusLine.textContent = text;
}
function render(text: string) {
  answer.textContent = text;
  sessionStorage.setItem('text', text);
}
async function resume(id: string) {
  try {
    await attachAgentRunWithReconnect(
      id,
      async (signal) => {
        await resumeAgentRun(id, { onChunk: render }, { signal });
      },
      { onReconnectScheduled: () => show('等待重连') }
    );
    show('已重建');
  } catch (err) {
    show(err.status === 410 ? '任务已不可用' : '重连失败');
  }
}
async function chat() {
  const previous = sessionStorage.getItem('run');
  if (previous) {
    render(sessionStorage.getItem('text') || '');
    return resume(previous);
  }
  const endpoint =
    scenario === '中断' ? '/plain' : scenario === '部分' ? '/plain?partial' : '/start';
  try {
    await consumeChatResponse(await fetch(endpoint), {
      onRunAttached: (id) => sessionStorage.setItem('run', id),
      onChunk: (delta) => render(answer.textContent + delta),
      onDone: () => show('正常收尾'),
    });
  } catch {
    const id = sessionStorage.getItem('run');
    if (id) await resume(id);
    else show('收到中断错误');
  }
}
async function parse() {
  const { failed } = await (await fetch('/parse?v=1&fail')).json();
  show('第 ' + failed.join('、') + ' 区失败，共 3 区');
  const button = document.createElement('button');
  button.textContent = scenario === '整篇' ? '整篇重试' : '仅重试失败分区';
  button.onclick = async () => {
    button.disabled = true;
    const response = await fetch('/parse?v=1' + (scenario === '整篇' ? '' : '&one'));
    if (response.status === 409) show('版本已变更');
    else if (!(await response.json()).failed.length) show('3 区已就绪');
  };
  document.querySelector('section').append(button);
}
if (['整篇', '局部', '过期'].includes(scenario)) void parse();
else void chat();
