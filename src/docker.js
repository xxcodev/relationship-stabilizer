/** Container entry point for the dashboard, schedulers, and Chromium display. */
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const env = require('./env');
const { Host } = require('./host');
const { loadCredentials } = require('./docker-web');

const XVFB_SCREEN = '1920x1080x24';

function displayReady(socketPath) {
  return new Promise((resolve) => {
    const socket = net.connect(socketPath);
    const finish = (ready) => { socket.destroy(); resolve(ready); };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(400, () => finish(false));
  });
}

async function main() {
  loadCredentials();
  env.resolveDashboardTls();
  const display = process.env.DISPLAY || ':99';
  const number = /^:(\d+)$/.exec(display)?.[1];
  if (!number) throw new Error('DISPLAY must be a local X display, for example :99');
  const displaySocket = `/tmp/.X11-unix/X${number}`;
  if (await displayReady(displaySocket)) throw new Error(`X display ${display} is already in use`);
  // Docker can preserve /tmp across restarts after killing PID 1. An inactive display's
  // previous PID can also be assigned to a different process in the new namespace.
  for (const file of [displaySocket, `/tmp/.X${number}-lock`]) fs.rmSync(file, { force: true });

  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heartbeat-run-'));
  const children = [];
  let host;
  let shutdown;

  function stop(code) {
    if (!shutdown) {
      shutdown = (async () => {
        try {
          if (host) await host.stop();
        } finally {
          for (const child of children.reverse()) child.kill('SIGTERM');
          await sleep(250);
          fs.rmSync(runDir, { recursive: true, force: true });
          process.exit(code);
        }
      })();
    }
    return shutdown;
  }

  function start(name, args) {
    const child = spawn(name, args, { env: { ...process.env, DISPLAY: display }, stdio: ['ignore', 'ignore', 'inherit'] });
    const failed = (error) => {
      if (shutdown) return;
      console.error(error);
      void stop(1);
    };
    child.on('error', failed);
    child.on('exit', (code, signal) => failed(`${name} stopped (${code ?? signal})`));
    children.push(child);
  }

  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void stop(0));
  try {
    start('Xvfb', [display, '-screen', '0', XVFB_SCREEN, '-nolisten', 'tcp']);
    const deadline = Date.now() + 8000;
    while (!(await displayReady(displaySocket))) {
      if (shutdown) return;
      if (Date.now() >= deadline) throw new Error('Chromium virtual display did not become ready');
      await sleep(150);
    }
    if (shutdown) return;
    start('fluxbox', []);
    host = new Host({
      dataDir: env.DATA_DIR,
      port: env.dashboard.port,
      runDir,
      readyPath: '/healthz',
      shutdownGraceMs: 5500,
      env: { DF_DOCKER: '1', DISPLAY: display },
      onLog: console.log,
    });
    await host.start();
  } catch (error) {
    console.error(error.message);
    await stop(1);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { XVFB_SCREEN };
