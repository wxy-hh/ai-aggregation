import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import {
  applyWebPortConfig,
  isPortFree,
  isPortOpen,
  PREFERRED_WEB_PORT,
  PROJECT_ROOT,
  resolveWebPort,
  RTASR_GATEWAY_PORT,
  syncRtasrDevVars,
} from './dev-port.mjs';

let cleanupInProgress = false;
let ownedRedisProcess = null;
let ownedDockerRedis = false;

function getRedisConfig() {
  const host = process.env.REDIS_HOST || '127.0.0.1';
  const port = Number(process.env.REDIS_PORT || '6379');

  return {
    host,
    port,
    url: `redis://${host}:${port}`,
  };
}

async function main() {
  console.log('启动本地开发环境...');
  loadSharedEnv();
  process.env.WRANGLER_SEND_METRICS = process.env.WRANGLER_SEND_METRICS || 'false';
  logEnvStatus();
  registerCleanupHandlers();

  // 不主动杀任何已有进程：Web 端口冲突走自动漂移，进程生命周期由各终端自行管理
  await ensureRedis();

  // 端口决议单点：此处选定端口并完成全链路同步，next-dev.mjs 仅透传消费
  const activeWebPort = await resolveWebPort();
  applyWebPortConfig(activeWebPort);

  if (activeWebPort !== PREFERRED_WEB_PORT) {
    console.warn(
      '   提示：若已有其他 dev 实例仍在运行，多个 Worker 会连接同一 Redis 队列并竞争消费任务。'
    );
  }

  const startGateway = await resolveGatewayStartup(activeWebPort);

  // 竞态兜底：决议后若端口被抢，Next 内置重试会静默漂移，轮询校验把静默失败变响亮
  void verifyWebPortStarted(activeWebPort);

  await runTurboDev({ startGateway });
}

/**
 * 加载各应用的本地共享环境变量文件
 */
function loadSharedEnv() {
  const envFiles = [
    path.resolve(PROJECT_ROOT, 'apps/web/.env.local'),
    path.resolve(PROJECT_ROOT, 'apps/worker/.env.local'),
  ];

  for (const filePath of envFiles) {
    if (!fs.existsSync(filePath)) continue;

    const content = fs.readFileSync(filePath, 'utf8');
    for (const rawLine of content.split('\n')) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;

      const separatorIndex = line.indexOf('=');
      if (separatorIndex === -1) continue;

      const key = line.slice(0, separatorIndex).trim();
      // 保持与 dotenv 一致：已存在的环境变量（含外部注入）不进行覆盖
      if (!key || process.env[key] !== undefined) continue;

      let value = line.slice(separatorIndex + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }

      process.env[key] = value;
    }
  }
}

function logEnvStatus() {
  console.log(
    `共享环境加载完成：ARK_API_KEY=${process.env.ARK_API_KEY ? '已设置' : '未设置'}，REDIS_HOST=${process.env.REDIS_HOST || '127.0.0.1'}`
  );
}

/**
 * 确保 Redis 服务正常可用，若未运行则依次尝试本地服务与 Docker 容器
 */
async function ensureRedis() {
  const { host, port, url } = getRedisConfig();

  if (await isPortOpen(host, port)) {
    console.log(`Redis 已就绪: ${url}`);
    return;
  }

  if (await hasCommand('redis-server')) {
    console.log('检测到本地 redis-server，尝试为当前开发会话启动临时 Redis...');
    ownedRedisProcess = spawn(
      'redis-server',
      [
        '--port',
        String(port),
        '--bind',
        host,
        '--save',
        '',
        '--appendonly',
        'no',
      ],
      {
        stdio: 'inherit',
        env: process.env,
        cwd: PROJECT_ROOT,
      }
    );

    const exitedEarly = await Promise.race([
      waitForRedis().then((ready) => !ready),
      onceExit(ownedRedisProcess).then(() => true),
    ]);

    if (!exitedEarly && (await isPortOpen(host, port))) {
      console.log(`临时 Redis 启动完成: ${url}`);
      return;
    }
    if (ownedRedisProcess?.pid) {
      ownedRedisProcess.kill('SIGTERM');
    }
    ownedRedisProcess = null;
  }

  if (await hasCommand('brew')) {
    const hasRedisFormula = await hasBrewFormula('redis');
    if (hasRedisFormula) {
      console.log('检测到 Homebrew 已安装 Redis，但未找到可执行启动结果，继续尝试其他方式...');
    }
  }

  if (!(await hasCommand('docker'))) {
    throw new Error(
      `Redis 未运行，且当前环境没有可用的 Docker。请先安装并启动本地 Redis，或安装 Docker 后再执行 pnpm dev。`
    );
  }

  console.log('Redis 未运行，尝试通过 docker compose 启动 redis 服务...');
  await runCommand('docker', ['compose', '-f', 'infra/docker/docker-compose.yml', 'up', '-d', 'redis']);
  ownedDockerRedis = true;

  if (await waitForRedis()) {
    console.log(`Docker Redis 启动完成: ${url}`);
    return;
  }

  throw new Error('Redis 启动超时，请检查 docker compose 与 redis 容器状态。');
}

async function runTurboDev({ startGateway }) {
  const filters = ['--filter=@repo/web', '--filter=@repo/worker'];
  if (startGateway) {
    filters.push('--filter=@repo/worker-rtasr');
  }

  // 流式输出模式便于在控制台清晰查看各服务的交错日志
  await runCommand('pnpm', [
    'turbo',
    'run',
    'dev',
    ...filters,
    '--ui=stream',
    '--output-logs=full',
  ]);
}

/**
 * 检查 rtasr 语音网关端口可用性，决定是否在本次启动中拉起网关
 * 网关端口固定（不随 Web 漂移）：8787 空闲时才写入 .dev.vars 并启动新网关；
 * 被占用时不启动新网关、不改写 .dev.vars，避免干扰已在运行的网关及其计费回调地址。
 *
 * @param {number} webPort 本次选定的 Web 端口
 * @returns {Promise<boolean>} 本次是否拉起 rtasr 网关
 */
async function resolveGatewayStartup(webPort) {
  if (await isPortFree(RTASR_GATEWAY_PORT)) {
    syncRtasrDevVars(webPort);
    return true;
  }

  console.warn(
    `⚠️  rtasr 语音网关端口 ${RTASR_GATEWAY_PORT} 已被占用：本次不启动新的语音网关，也不改写 .dev.vars。`
  );
  console.warn(
    `   语音转写将连接已在 ${RTASR_GATEWAY_PORT} 上运行的网关（其计费回调指向原实例的 Web 端口），其余功能不受影响。`
  );
  console.warn(
    `   可手动检查占用进程: lsof -nP -iTCP:${RTASR_GATEWAY_PORT} -sTCP:LISTEN`
  );
  return false;
}

/**
 * 启动后校验选定端口确实开始监听
 * 决议到 Next 实际绑定之间存在秒级窗口，若端口被抢 Next 会静默漂移（内置重试），
 * 而回调/计费配置已指向原端口——无法自动修复，因此超时时大声报警提示重启
 */
async function verifyWebPortStarted(webPort, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await isPortOpen('127.0.0.1', webPort)) {
      return;
    }
    await delay(500);
  }

  console.warn('');
  console.warn(
    `⚠️  端口 ${webPort} 在 ${Math.round(timeoutMs / 1000)} 秒内未开始监听：Next 可能已被抢端口并静默漂移。`
  );
  console.warn('   回调/计费链路可能已断裂，建议 Ctrl+C 后重新执行 pnpm dev。');
  console.warn('');
}

function registerCleanupHandlers() {
  const handleSignal = async (signal) => {
    await cleanup(signal);
    process.exit(0);
  };

  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);
  process.on('exit', () => {
    void cleanup('退出');
  });
}

async function cleanup(reason) {
  if (cleanupInProgress) return;
  cleanupInProgress = true;

  try {
    if (ownedRedisProcess && !ownedRedisProcess.killed) {
      console.log(`准备关闭当前会话临时 Redis（原因: ${reason}）...`);
      ownedRedisProcess.kill('SIGTERM');
      await Promise.race([onceExit(ownedRedisProcess), delay(2000)]);
      ownedRedisProcess = null;
    }

    if (ownedDockerRedis) {
      console.log(`准备停止当前会话拉起的 Docker Redis（原因: ${reason}）...`);
      try {
        await runCommand('docker', [
          'compose',
          '-f',
          'infra/docker/docker-compose.yml',
          'stop',
          'redis',
        ]);
      } catch {
        // 退出清理阶段忽略停止失败
      }
      ownedDockerRedis = false;
    }
  } finally {
    cleanupInProgress = false;
  }
}

async function hasCommand(command) {
  try {
    await runCommand('sh', ['-c', `command -v ${command}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function hasBrewFormula(name) {
  try {
    await runCommand('brew', ['list', name], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function waitForRedis() {
  const { host, port } = getRedisConfig();

  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (await isPortOpen(host, port)) {
      return true;
    }
    await delay(500);
  }

  return false;
}

async function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const { allowNonZeroExit = false, ...spawnOptions } = options;
    const child = spawn(command, args, {
      stdio: 'inherit',
      env: process.env,
      cwd: PROJECT_ROOT,
      ...spawnOptions,
    });

    child.on('exit', (code) => {
      if (code === 0 || allowNonZeroExit) {
        resolve();
        return;
      }

      reject(new Error(`${command} ${args.join(' ')} 执行失败，退出码 ${code ?? '未知'}`));
    });

    child.on('error', reject);
  });
}

function onceExit(child) {
  return new Promise((resolve) => {
    child.once('exit', () => resolve());
    child.once('error', () => resolve());
  });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
