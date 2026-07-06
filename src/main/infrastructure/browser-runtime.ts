import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { BrowserProfile, ProxyConfig } from '../../shared/types';
import { writeOne1Extension } from '../domain/one1-extension';
import {
  buildChromiumLaunchPlan,
  type BrowserLaunchOptions,
  type BrowserLaunchResult,
  type BrowserController,
  MockBrowserController
} from '../domain/chromium';
import type { SecretBox } from '../domain/encryption';
import { writeEnvironmentCheckPage } from '../domain/environment-check-page';
import { writeKernelPolicyFile, type KernelRuntimeManager } from '../domain/kernel-runtime';
import type { LocalProxyManager } from '../domain/local-proxy';
import { assertRuntimeChannelSupported } from '../domain/runtime-channel-policy';
import type { ChromiumInstaller } from './chromium-installer';
import { resolveChromiumSpawnCommand } from './chromium-spawn';

export interface One1RuntimeConfig {
  staticExtensionDir: string;
  resolveLocalApi: () => { baseUrl: string; token: string } | null;
}

export function createBrowserController(options: {
  chromiumInstaller: ChromiumInstaller;
  kernelRuntimeManager: KernelRuntimeManager;
  localProxyManager: LocalProxyManager;
  dataDir: string;
  secretBox: SecretBox;
  isE2E: boolean;
  serverMode?: boolean;
  one1?: One1RuntimeConfig;
}): BrowserController {
  if (options.isE2E) {
    return new MockBrowserController(options.dataDir, options.localProxyManager, (value) => options.secretBox.decrypt(value));
  }
  return new ExternalChromiumController(
    options.chromiumInstaller,
    options.kernelRuntimeManager,
    options.localProxyManager,
    options.dataDir,
    options.secretBox,
    options.serverMode ?? false,
    options.one1 ?? null
  );
}

class ExternalChromiumController implements BrowserController {
  private readonly running = new Map<string, ChildProcess>();

  constructor(
    private readonly chromiumInstaller: ChromiumInstaller,
    private readonly kernelRuntimeManager: KernelRuntimeManager,
    private readonly localProxyManager: LocalProxyManager,
    private readonly dataDir: string,
    private readonly secretBox: SecretBox,
    private readonly serverMode: boolean,
    private readonly one1: One1RuntimeConfig | null = null
  ) {}

  // One1 合规风险识别:该 profile 开启时,生成一份内置扩展(注入 loopback 配置)并返回其目录。
  private resolveOne1ExtensionDirs(profile: BrowserProfile): string[] {
    if (!this.one1 || profile.fingerprintPolicy.one1Detection !== 'on') {
      return [];
    }
    const localApi = this.one1.resolveLocalApi();
    if (!localApi) {
      return [];
    }
    const extensionDir = writeOne1Extension({
      extensionDir: path.join(profile.userDataDir, 'one1-extension'),
      staticDir: this.one1.staticExtensionDir,
      localApiBaseUrl: localApi.baseUrl,
      token: localApi.token,
      profileId: profile.id
    });
    return [extensionDir];
  }

  async launch(profile: BrowserProfile, proxy: ProxyConfig | null, options: BrowserLaunchOptions = {}): Promise<BrowserLaunchResult> {
    assertRuntimeChannelSupported(profile.runtimeChannel);
    const officialInstallation = profile.runtimeChannel === 'official' ? await this.chromiumInstaller.ensureInstalled() : null;
    const kernelInstallation =
      profile.runtimeChannel === 'custom-kernel' ? await this.kernelRuntimeManager.ensureInstalled() : null;
    let localProxy = undefined as Awaited<ReturnType<LocalProxyManager['start']>> | undefined;
    let kernelPolicyPath: string | undefined;

    if (proxy) {
      localProxy = await this.localProxyManager.start(profile.id, {
        scheme: proxy.scheme,
        host: proxy.host,
        port: proxy.port,
        ...(proxy.username ? { username: proxy.username } : {}),
        ...(proxy.encryptedPassword ? { password: this.secretBox.decrypt(proxy.encryptedPassword) } : {})
      });
    }

    mkdirSync(profile.userDataDir, { recursive: true });
    if (profile.runtimeChannel === 'custom-kernel') {
      kernelPolicyPath = writeKernelPolicyFile(profile);
    }
    const environmentCheckPage = writeEnvironmentCheckPage({
      dataDir: this.dataDir,
      fingerprintPolicy: profile.fingerprintPolicy,
      proxyDiagnostic: options.proxyDiagnostic
    });
    const plan = buildChromiumLaunchPlan({
      executablePath: kernelInstallation?.executablePath ?? officialInstallation?.executablePath ?? '',
      profile,
      proxy,
      proxyServerOverride: localProxy ? `http://${localProxy.listenHost}:${localProxy.listenPort}` : undefined,
      extensionDirs: this.resolveOne1ExtensionDirs(profile),
      kernelPolicyPath,
      googleApiEnvironment: options.googleApiEnvironment,
      startUrl: environmentCheckPage.url,
      startUrls: options.startUrls
    });
    const spawnCommand = resolveChromiumSpawnCommand({
      executablePath: plan.executablePath,
      args: plan.args,
      env: plan.env,
      serverMode: this.serverMode
    });
    const child = spawn(spawnCommand.command, spawnCommand.args, {
      env: spawnCommand.env,
      stdio: 'ignore',
      detached: true
    });
    child.unref();
    this.running.set(profile.id, child);
    child.once('exit', () => {
      this.running.delete(profile.id);
      void this.localProxyManager.stop(profile.id);
    });
    return {
      pid: child.pid ?? 0,
      runtimeChannel: profile.runtimeChannel,
      localProxy,
      kernelPolicyPath,
      kernelVersion: kernelInstallation?.manifest.version
    };
  }

  async stop(profileId: string): Promise<void> {
    const child = this.running.get(profileId);
    if (!child) {
      return;
    }
    child.kill();
    this.running.delete(profileId);
    await this.localProxyManager.stop(profileId);
  }

  has(profileId: string): boolean {
    return this.running.has(profileId);
  }
}
