import { describe, expect, it } from 'vitest';
import { buildChromiumLaunchPlan } from '../src/main/domain/chromium';
import type { BrowserProfile, ProxyConfig } from '../src/shared/types';

function createTestProfile(runtimeChannel: BrowserProfile['runtimeChannel'] = 'official'): BrowserProfile {
  return {
    id: 'profile-1',
    name: '运营环境 1',
    owner: '',
    notes: '',
    groupName: '',
    tags: ['合规'],
    status: 'closed',
    userDataDir: '/tmp/fingerbrowser/profile-1',
    chromiumVersion: 'stable',
    runtimeChannel,
    fingerprintPolicy: {
      locale: 'zh-CN',
      timezone: 'Asia/Shanghai',
      windowSize: { width: 1360, height: 900 },
      permissionDefaults: 'deny',
      webrtcIpPolicy: 'disable_non_proxied_udp'
    },
    proxyId: 'proxy-1',
    lastLaunchedAt: null,
    archivedAt: null,
    createdAt: '2026-04-29T00:00:00.000Z',
    updatedAt: '2026-04-29T00:00:00.000Z'
  };
}

describe('Chromium launch planning', () => {
  it('builds privacy-normalized launch args without leaking proxy credentials', () => {
    const profile = createTestProfile();
    const proxy: ProxyConfig = {
      id: 'proxy-1',
      scheme: 'http',
      host: '127.0.0.1',
      port: 8080,
      username: 'operator',
      encryptedPassword: 'encrypted-password',
      bypassList: ['localhost'],
      lastTestStatus: 'passed'
    };

    const plan = buildChromiumLaunchPlan({
      executablePath: '/Applications/Chromium.app/Contents/MacOS/Chromium',
      profile,
      proxy,
      proxyServerOverride: 'http://127.0.0.1:18080'
    });

    expect(plan.args).toContain('--user-data-dir=/tmp/fingerbrowser/profile-1');
    expect(plan.args).toContain('--lang=zh-CN');
    expect(plan.args).toContain('--window-size=1360,900');
    expect(plan.args).toContain('--deny-permission-prompts');
    expect(plan.args).toContain('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
    expect(plan.args).toContain('--proxy-server=http://127.0.0.1:18080');
    expect(plan.args).toContain('--proxy-bypass-list=localhost');
    expect(plan.args).not.toContain(expect.stringContaining('8080'));
    expect(plan.args).not.toContain(expect.stringContaining('--load-extension='));
    expect(plan.env.TZ).toBe('Asia/Shanghai');
    expect(JSON.stringify(plan)).not.toContain('encrypted-password');
  });

  it('loads a built-in One1 extension and bypasses proxy for the loopback hop', () => {
    const profile = createTestProfile();
    const proxy: ProxyConfig = {
      id: 'proxy-1',
      scheme: 'http',
      host: 'proxy.test',
      port: 8080,
      username: 'operator',
      encryptedPassword: 'encrypted-password',
      bypassList: [],
      lastTestStatus: 'passed'
    };
    const plan = buildChromiumLaunchPlan({
      executablePath: '/bin/chromium',
      profile,
      proxy,
      proxyServerOverride: 'http://127.0.0.1:18080',
      extensionDirs: ['/res/one1-extension'],
      proxyAuthExtensionDir: '/tmp/proxy-auth-ext'
    });
    // One1 扩展与代理认证扩展共存,单个 --load-extension 逗号合并。
    expect(plan.args).toContain('--load-extension=/res/one1-extension,/tmp/proxy-auth-ext');
    // 带外:loopback 被加进代理绕过。
    const bypass = plan.args.find((a) => a.startsWith('--proxy-bypass-list='));
    expect(bypass).toBeDefined();
    expect(bypass).toContain('127.0.0.1');
    expect(bypass).toContain('localhost');
  });

  it('loads the One1 extension without a proxy (no bypass needed)', () => {
    const plan = buildChromiumLaunchPlan({
      executablePath: '/bin/chromium',
      profile: createTestProfile(),
      proxy: null,
      extensionDirs: ['/res/one1-extension']
    });
    expect(plan.args).toContain('--load-extension=/res/one1-extension');
    expect(plan.args.some((a) => a.startsWith('--proxy-bypass-list='))).toBe(false);
  });

  it('opens the local environment check page as the first tab when provided', () => {
    const profile = createTestProfile('custom-kernel');

    const plan = buildChromiumLaunchPlan({
      executablePath: '/Applications/FingerBrowser Kernel.app/Contents/MacOS/Chromium',
      profile,
      proxy: null,
      kernelPolicyPath: '/tmp/fingerbrowser/profile-1/fingerbrowser_policy.json',
      startUrl: 'file:///tmp/fingerbrowser/environment-check/environment-check.html'
    });

    expect(plan.startUrl).toBe('file:///tmp/fingerbrowser/environment-check/environment-check.html');
    expect(plan.startUrls).toEqual(['file:///tmp/fingerbrowser/environment-check/environment-check.html']);
    expect(plan.args.at(-1)).toBe('file:///tmp/fingerbrowser/environment-check/environment-check.html');
    expect(plan.args).toContain('--fingerbrowser-policy=/tmp/fingerbrowser/profile-1/fingerbrowser_policy.json');
  });

  it('opens environment check first and bound credential URLs after it without exposing passwords', () => {
    const profile = createTestProfile();

    const plan = buildChromiumLaunchPlan({
      executablePath: '/Applications/Chromium.app/Contents/MacOS/Chromium',
      profile,
      proxy: null,
      startUrl: 'file:///tmp/fingerbrowser/environment-check/environment-check.html',
      startUrls: ['https://admin.acme.test/login', 'https://mail.acme.test/']
    });

    expect(plan.startUrls).toEqual([
      'file:///tmp/fingerbrowser/environment-check/environment-check.html',
      'https://admin.acme.test/login',
      'https://mail.acme.test/'
    ]);
    expect(plan.args.slice(-3)).toEqual(plan.startUrls);
    expect(JSON.stringify(plan)).not.toContain('plain-password');
  });

  it('maps FingerBrowser Google API runtime credentials into Chromium environment without command-line exposure', () => {
    const profile = createTestProfile('custom-kernel');

    const plan = buildChromiumLaunchPlan({
      executablePath: '/Applications/FingerBrowser Kernel.app/Contents/MacOS/Chromium',
      profile,
      proxy: null,
      kernelPolicyPath: '/tmp/fingerbrowser/profile-1/fingerbrowser_policy.json',
      googleApiEnvironment: {
        FINGERBROWSER_GOOGLE_API_KEY: 'google-api-key',
        FINGERBROWSER_GOOGLE_DEFAULT_CLIENT_ID: 'google-client-id',
        FINGERBROWSER_GOOGLE_DEFAULT_CLIENT_SECRET: 'google-client-secret'
      }
    });

    expect(plan.env.GOOGLE_API_KEY).toBe('google-api-key');
    expect(plan.env.GOOGLE_DEFAULT_CLIENT_ID).toBe('google-client-id');
    expect(plan.env.GOOGLE_DEFAULT_CLIENT_SECRET).toBe('google-client-secret');
    expect(plan.args.join(' ')).not.toContain('google-api-key');
    expect(plan.args.join(' ')).not.toContain('google-client-secret');
  });
});
