/**
 * @file Unit tests for the optional desktop-Chrome device fingerprint.
 */
const test = require('node:test');
const assert = require('node:assert');
const device = require('../src/device-profile');

function withProfile(value, fn) {
  const previous = process.env.DF_DEVICE_PROFILE;
  if (value === undefined) delete process.env.DF_DEVICE_PROFILE;
  else process.env.DF_DEVICE_PROFILE = value;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.DF_DEVICE_PROFILE;
    else process.env.DF_DEVICE_PROFILE = previous;
  }
}

test('device profile is disabled by default and keeps the legacy user agent', () => {
  withProfile(undefined, () => {
    assert.strictEqual(device.profile(), null);
    assert.strictEqual(device.userAgent(), device.LEGACY_UA);
    assert.deepStrictEqual(device.launchOptions(null), {});
    assert.deepStrictEqual(device.clientHintHeaders(null), {});
    assert.strictEqual(device.initScript(null), '');
  });
  withProfile('off', () => {
    assert.strictEqual(device.profile(), null);
  });
});

test('windows persona keeps UA, Client Hints, navigator and WebGL consistent', () => {
  withProfile('windows', () => {
    const persona = device.profile({ major: 159 });
    assert.strictEqual(persona.id, 'windows');
    assert.match(persona.userAgent, /Windows NT 10\.0; Win64; x64/);
    assert.match(persona.userAgent, /Chrome\/159\.0\.0\.0/);
    assert.strictEqual(persona.platform, 'Win32');
    assert.strictEqual(persona.uaMetadata.platform, 'Windows');
    assert.strictEqual(persona.secChUaPlatform, '"Windows"');
    assert.match(persona.secChUa, /"Google Chrome";v="159"/);

    const launch = device.launchOptions(persona);
    assert.strictEqual(launch.userAgent, persona.userAgent);
    assert.deepStrictEqual(launch.viewport, { width: 1536, height: 864 });
    assert.deepStrictEqual(launch.screen, { width: 1536, height: 864 });
    assert.strictEqual(launch.deviceScaleFactor, 1.25);
    assert.strictEqual(launch.locale, 'zh-CN');
    assert.strictEqual(launch.timezoneId, 'Asia/Shanghai');
    assert.ok(launch.args.includes('--lang=zh-CN'));
    assert.ok(launch.args.includes('--disable-blink-features=AutomationControlled'));
    assert.deepStrictEqual(launch.ignoreDefaultArgs, ['--enable-automation']);

    const cdp = device.cdpOverride(persona);
    assert.strictEqual(cdp.platform, 'Win32');
    assert.strictEqual(cdp.userAgent, persona.userAgent);
    assert.strictEqual(cdp.userAgentMetadata.platform, 'Windows');

    const script = device.initScript(persona);
    assert.match(script, /hardwareConcurrency/);
    assert.match(script, /navigator|Navigator\.prototype/);
    assert.match(script, /Intel\(R\) UHD Graphics 630/);
    assert.match(script, /platform/);
    assert.match(script, /webdriver/);

    const hints = device.clientHintHeaders(persona);
    assert.strictEqual(hints['sec-ch-ua-platform'], '"Windows"');
    assert.strictEqual(hints['sec-ch-ua-mobile'], '?0');
    assert.match(hints['sec-ch-ua'], /Chromium/);
  });
});

test('mac persona reports macIntel / macOS', () => {
  withProfile('mac', () => {
    const persona = device.profile({ major: 131 });
    assert.strictEqual(persona.id, 'mac');
    assert.match(persona.userAgent, /Macintosh; Intel Mac OS X/);
    assert.match(persona.userAgent, /Chrome\/131\.0\.0\.0/);
    assert.strictEqual(persona.platform, 'MacIntel');
    assert.strictEqual(persona.uaMetadata.platform, 'macOS');
    assert.strictEqual(persona.secChUaPlatform, '"macOS"');
    assert.strictEqual(persona.deviceScaleFactor, 2);
  });
});

test('DF_DEVICE_CHROME_MAJOR overrides the spoofed Chrome major version', () => {
  const previous = process.env.DF_DEVICE_CHROME_MAJOR;
  process.env.DF_DEVICE_CHROME_MAJOR = '131';
  try {
    withProfile('windows', () => {
      const persona = device.profile();
      assert.match(persona.userAgent, /Chrome\/131\.0\.0\.0/);
      assert.match(persona.secChUa, /"Chromium";v="131"/);
    });
  } finally {
    if (previous === undefined) delete process.env.DF_DEVICE_CHROME_MAJOR;
    else process.env.DF_DEVICE_CHROME_MAJOR = previous;
  }
});

test('detectChromeMajor tolerates missing executables', () => {
  assert.strictEqual(device.detectChromeMajor(null), null);
  assert.strictEqual(device.detectChromeMajor('/nonexistent/chrome'), null);
});
