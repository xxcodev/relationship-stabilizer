/**
 * @file Consistent desktop-Chrome device fingerprint for the Douyin browser flows.
 *
 * The container runs Playwright's Chromium on Linux under Xvfb. Douyin sees that as an unusual
 * device (Linux UA, `navigator.webdriver`, software-rendered WebGL/SwiftShader, odd screen size),
 * which raises the risk score of the login and of the exported session.
 *
 * When `DF_DEVICE_PROFILE` is `windows` or `mac`, the browser is presented as a mainstream
 * desktop Chrome on that OS and every signal is kept consistent with it:
 *   - UA string + Client Hints (`sec-ch-ua*`, `navigator.userAgentData`) via CDP;
 *   - `navigator.platform`, `hardwareConcurrency`, `deviceMemory` and `navigator.webdriver`;
 *   - WebGL vendor/renderer (Xvfb otherwise reports Mesa/llvmpipe);
 *   - viewport, screen size, DPR, locale and timezone.
 *
 * `DF_DEVICE_PROFILE=off` (default) keeps the old behaviour. `DF_DEVICE_CHROME_MAJOR` pins the
 * Chrome major version used in the spoofed UA/Client Hints (defaults to the installed Chromium
 * when it can be detected, else 159).
 *
 * This module is dependency-free so it can be unit-tested without playwright installed.
 */
const { execFileSync } = require('child_process');

const DEFAULT_MAJOR = 159;
const LEGACY_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';

function majorFromEnv() {
  const value = Number(process.env.DF_DEVICE_CHROME_MAJOR);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/** Read the real major version from the Playwright/Chrome executable, when possible. */
function detectChromeMajor(executablePath) {
  if (!executablePath) return null;
  try {
    const out = String(execFileSync(executablePath, ['--version'], { encoding: 'utf8', timeout: 5000 }));
    const match = /(?:Chrome|Chromium)(?:\s+for\s+Testing)?\s+(\d+)/i.exec(out);
    const major = match ? Number(match[1]) : null;
    return Number.isInteger(major) && major > 0 ? major : null;
  } catch (e) {
    return null;
  }
}

// Chrome for Testing reports an unbranded `Chromium` list; real desktop Chrome puts
// "Google Chrome" first. The GREASE token matches what current Chromium builds emit.
const brandList = (major) => [
  { brand: 'Google Chrome', version: String(major) },
  { brand: 'Chromium', version: String(major) },
  { brand: 'Not/A)Brand', version: '8' },
];

const fullVersionList = (major) => [
  { brand: 'Google Chrome', version: `${major}.0.0.0` },
  { brand: 'Chromium', version: `${major}.0.0.0` },
  { brand: 'Not/A)Brand', version: '8.0.0.0' },
];

function secChUa(major) {
  return brandList(major)
    .map((item) => `"${item.brand}";v="${item.version}"`)
    .join(', ');
}

/** Windows 10 + Chrome (1920x1080 at 125% scaling -> 1536x864 CSS px, DPR 1.25). */
function windowsPersona(major) {
  return {
    id: 'windows',
    major,
    userAgent:
      `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ` +
      `Chrome/${major}.0.0.0 Safari/537.36`,
    platform: 'Win32',
    locale: 'zh-CN',
    acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8',
    viewport: { width: 1536, height: 864 },
    screen: { width: 1536, height: 864 },
    deviceScaleFactor: 1.25,
    hardwareConcurrency: 8,
    deviceMemory: 8,
    webgl: {
      vendor: 'Google Inc. (Intel)',
      renderer:
        'ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E9B) Direct3D11 vs_5_0 ps_5_0, D3D11)',
      debugVendor: 'WebKit',
      debugRenderer: 'WebKit WebGL',
    },
    uaMetadata: {
      brands: brandList(major),
      fullVersionList: fullVersionList(major),
      platform: 'Windows',
      platformVersion: '10.0.0',
      architecture: 'x86',
      model: '',
      mobile: false,
      bitness: '64',
      wow64: false,
    },
    secChUa: secChUa(major),
    secChUaPlatform: '"Windows"',
  };
}

/** MacBook Pro 14" (Apple M1) + Chrome: 1512x982 screen, DPR 2. */
function macPersona(major) {
  return {
    id: 'mac',
    major,
    userAgent:
      `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) ` +
      `Chrome/${major}.0.0.0 Safari/537.36`,
    platform: 'MacIntel',
    locale: 'zh-CN',
    acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8',
    viewport: { width: 1512, height: 870 },
    screen: { width: 1512, height: 982 },
    deviceScaleFactor: 2,
    hardwareConcurrency: 8,
    deviceMemory: 8,
    webgl: {
      vendor: 'Google Inc. (Apple)',
      renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)',
      debugVendor: 'WebKit',
      debugRenderer: 'WebKit WebGL',
    },
    uaMetadata: {
      brands: brandList(major),
      fullVersionList: fullVersionList(major),
      platform: 'macOS',
      platformVersion: '14.5.0',
      architecture: 'arm',
      model: '',
      mobile: false,
      bitness: '64',
      wow64: false,
    },
    secChUa: secChUa(major),
    secChUaPlatform: '"macOS"',
  };
}

/**
 * Resolve the configured device persona.
 * @param {{major?: number|null}} options
 * @returns {object|null} persona, or null when spoofing is disabled
 */
function isEnabled() {
  const name = String(process.env.DF_DEVICE_PROFILE || 'off').trim().toLowerCase();
  return !!name && name !== 'off' && name !== 'native' && name !== 'none';
}

function profile(options = {}) {
  if (!isEnabled()) return null;
  const name = String(process.env.DF_DEVICE_PROFILE || 'off').trim().toLowerCase();
  const major = options.major || majorFromEnv() || DEFAULT_MAJOR;
  if (name === 'mac' || name === 'macos' || name === 'osx') return macPersona(major);
  return windowsPersona(major);
}

/** UA used by the pure-HTTP send/read path (falls back to the historical literal). */
function userAgent(persona = profile()) {
  return process.env.API_UA || (persona ? persona.userAgent : LEGACY_UA);
}

/** Client Hint headers matching the persona; empty object when spoofing is disabled. */
function clientHintHeaders(persona = profile()) {
  if (!persona) return {};
  return {
    'sec-ch-ua': persona.secChUa,
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': persona.secChUaPlatform,
  };
}

/** Extra options merged into playwright's launchPersistentContext. */
function launchOptions(persona) {
  if (!persona) return {};
  return {
    userAgent: persona.userAgent,
    locale: persona.locale,
    timezoneId: 'Asia/Shanghai',
    viewport: persona.viewport,
    screen: persona.screen,
    deviceScaleFactor: persona.deviceScaleFactor,
    colorScheme: 'light',
    extraHTTPHeaders: {
      'sec-ch-ua': persona.secChUa,
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': persona.secChUaPlatform,
    },
    args: [
      `--lang=${persona.locale}`,
      `--window-size=${persona.screen.width},${persona.screen.height}`,
      '--disable-blink-features=AutomationControlled',
    ],
    ignoreDefaultArgs: ['--enable-automation'],
  };
}

/** CDP Emulation.setUserAgentOverride payload (keeps HTTP Client Hints consistent). */
function cdpOverride(persona) {
  if (!persona) return null;
  return {
    userAgent: persona.userAgent,
    acceptLanguage: persona.acceptLanguage,
    platform: persona.platform,
    userAgentMetadata: persona.uaMetadata,
  };
}

/** Init script applied to every page: masks the obvious automation/Linux-only signals. */
function initScript(persona) {
  if (!persona) return '';
  const payload = {
    platform: persona.platform,
    hardwareConcurrency: persona.hardwareConcurrency,
    deviceMemory: persona.deviceMemory,
    webgl: persona.webgl,
    brands: persona.uaMetadata.brands,
    fullVersionList: persona.uaMetadata.fullVersionList,
    uaPlatform: persona.uaMetadata.platform,
    uaPlatformVersion: persona.uaMetadata.platformVersion,
    uaArchitecture: persona.uaMetadata.architecture,
    uaFullVersion: `${persona.major}.0.0.0`,
  };
  return `(() => {
  const P = ${JSON.stringify(payload)};
  try {
    const navProto = Navigator.prototype;
    try {
      Object.defineProperty(navProto, 'webdriver', { get: () => false, configurable: true });
    } catch (e) {}
    try {
      Object.defineProperty(navProto, 'hardwareConcurrency', { get: () => P.hardwareConcurrency, configurable: true });
    } catch (e) {}
    try {
      Object.defineProperty(navProto, 'deviceMemory', { get: () => P.deviceMemory, configurable: true });
    } catch (e) {}
    try {
      Object.defineProperty(navProto, 'maxTouchPoints', { get: () => 0, configurable: true });
    } catch (e) {}
    try {
      Object.defineProperty(navProto, 'platform', { get: () => P.platform, configurable: true });
    } catch (e) {}
    // The unbranded Chromium build reports a short "Chromium" brand list even after the CDP
    // override; real desktop Chrome exposes Google Chrome in navigator.userAgentData.
    try {
      const uaData = {
        brands: P.brands,
        mobile: false,
        platform: P.uaPlatform,
        getHighEntropyValues: () => Promise.resolve({
          brands: P.brands,
          fullVersionList: P.fullVersionList,
          mobile: false,
          platform: P.uaPlatform,
          platformVersion: P.uaPlatformVersion,
          architecture: P.uaArchitecture,
          bitness: '64',
          model: '',
          wow64: false,
          uaFullVersion: P.uaFullVersion,
        }),
        toJSON: () => ({ brands: P.brands, mobile: false, platform: P.uaPlatform }),
      };
      Object.defineProperty(navProto, 'userAgentData', { get: () => uaData, configurable: true });
    } catch (e) {}
    const patchWebgl = (Ctor) => {
      if (!Ctor || !Ctor.prototype || !Ctor.prototype.getParameter) return;
      const original = Ctor.prototype.getParameter;
      Ctor.prototype.getParameter = function (parameter) {
        try {
          if (parameter === 37445) return P.webgl.vendor;
          if (parameter === 37446) return P.webgl.renderer;
          if (parameter === 7936) return P.webgl.debugVendor;
          if (parameter === 7937) return P.webgl.debugRenderer;
        } catch (e) {}
        return original.apply(this, arguments);
      };
    };
    patchWebgl(window.WebGLRenderingContext);
    patchWebgl(window.WebGL2RenderingContext);
    if (!window.chrome) {
      window.chrome = {
        app: {
          isInstalled: false,
          InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
          RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
        },
        runtime: {},
      };
    }
  } catch (e) {}
})();`;
}

module.exports = {
  DEFAULT_MAJOR,
  LEGACY_UA,
  isEnabled,
  detectChromeMajor,
  profile,
  userAgent,
  clientHintHeaders,
  launchOptions,
  cdpOverride,
  initScript,
};
