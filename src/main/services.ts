import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import path from 'node:path';
import { app, clipboard, safeStorage } from 'electron';
import { createAppSettingsService, type AppSettingsService } from './domain/app-settings-service';
import { createCredentialService, type CredentialService } from './domain/credential-service';
import { createDesktopService, type DesktopService } from './domain/desktop-service';
import { createNodeSecretBox, createSafeStorageSecretBox, type SecretBox } from './domain/encryption';
import { createGoogleAccountService, type GoogleAccountService } from './domain/google-account-service';
import { getDeviceFingerprint } from './domain/license';
import { createLicenseService, type LicenseService } from './domain/license-service';
import { RELEASES_PAGE_URL } from './domain/release';
import { createTrialService, type TrialService } from './domain/trial-service';
import { createProfileService, type ProfileService } from './domain/profile-service';
import { createUserService, type UserService } from './domain/user-service';
import { createCloudClient } from './domain/cloud-client';
import { createTeamSyncKey } from './domain/cloud-crypto';
import { createCloudSyncService, type CloudSyncService } from './domain/cloud-sync-service';
import { createProxyPoolService, type ProxyPoolService } from './domain/proxy-pool-service';
import {
  createKernelRuntimeManager,
  createMockKernelRuntimeManager,
  type KernelRuntimeManager
} from './domain/kernel-runtime';
import { openApplicationDatabase } from './infrastructure/database';
import {
  createChromiumInstaller,
  createMockChromiumInstaller,
  type ChromiumInstaller
} from './infrastructure/chromium-installer';
import { createBrowserController } from './infrastructure/browser-runtime';
import type { BrowserController } from './domain/chromium';
import { LocalProxyManager } from './domain/local-proxy';
import { createLocalApiServer, createLocalApiToken, type LocalApiServer } from './domain/local-api';
import { createOne1DetectionService } from './domain/one1-detection-service';
import { assertLocalApiExternalBindingToken, resolveLocalApiHost } from './domain/local-api-binding';
import { launchProfileRuntime, stopProfileRuntime } from './domain/profile-runtime';
import { createCloudApiService, type CloudApiService } from '../../cloud-api/src/service';
import { createMemoryCloudStore } from '../../cloud-api/src/memory-store';
import { createMemoryObjectStorage } from '../../cloud-api/src/object-storage';

let embeddedCloudApi: CloudApiService | null = null;

export interface ApplicationServices {
  dataDir: string;
  localApiTokenPath: string | null;
  secretBox: SecretBox;
  appSettingsService: AppSettingsService;
  userService: UserService;
  syncService: CloudSyncService;
  profileService: ProfileService;
  proxyPoolService: ProxyPoolService;
  desktopService: DesktopService;
  credentialService: CredentialService;
  licenseService: LicenseService;
  googleAccountService: GoogleAccountService;
  trialService: TrialService;
  chromiumInstaller: ChromiumInstaller;
  kernelRuntimeManager: KernelRuntimeManager;
  localProxyManager: LocalProxyManager;
  localApiServer: LocalApiServer;
  browserController: BrowserController;
}

const ONE1_RISK_RANK: Record<string, number> = { none: 0, low: 1, medium: 2, high: 3 };
function rankRisk(risk: string): number {
  return ONE1_RISK_RANK[risk] ?? 0;
}

export function createApplicationServices(options: { serverMode?: boolean } = {}): ApplicationServices {
  const isE2E = process.env.FINGERBROWSER_E2E === '1';
  const serverMode = options.serverMode ?? false;
  const dataDir = process.env.FINGERBROWSER_DATA_DIR ?? path.join(app.getPath('userData'), 'data');
  mkdirSync(dataDir, { recursive: true });

  const secretBox =
    !isE2E && safeStorage.isEncryptionAvailable()
      ? createSafeStorageSecretBox(safeStorage)
      : createNodeSecretBox(`fingerbrowser:${dataDir}`);
  const db = openApplicationDatabase(path.join(dataDir, 'fingerbrowser.sqlite'));
  const appSettingsService = createAppSettingsService({ db });
  const cloudClient = createCloudClient(resolveEmbeddedCloudApi());
  const deviceName = `${hostname()} ${userInfo().username}`;
  const userService = createUserService({ db, cloudClient, deviceName });
  const profileService = createProfileService({
    db,
    dataDir,
    secretBox,
    getAuditActor: () => userService.currentActor()
  });
  const proxyPoolService = createProxyPoolService({ db, secretBox });
  const desktopService = createDesktopService({ db });
  const credentialService = createCredentialService({
    db,
    secretBox,
    writeClipboard: (value) => clipboard.writeText(value)
  });
  const syncService = createCloudSyncService({
    db,
    dataDir,
    secretBox,
    userService,
    profileService,
    credentialService,
    cloudClient
  });
  const deviceSeed = `${process.platform}:${hostname()}:${userInfo().username}:${app.getPath('userData')}`;
  const licenseService = createLicenseService({
    db,
    secretBox,
    signingSecret: process.env.FINGERBROWSER_LICENSE_SIGNING_SECRET ?? 'fingerbrowser-commercial-trial-dev-secret',
    deviceId: getDeviceFingerprint(deviceSeed)
  });
  const googleAccountService = createGoogleAccountService({
    settings: appSettingsService,
    secretBox
  });
  const trialService = createTrialService({
    db,
    exportDir: path.join(dataDir, 'exports'),
    version: {
      version: app.getVersion(),
      channel: 'trial',
      releaseUrl: RELEASES_PAGE_URL,
      platform: process.platform,
      arch: process.arch
    }
  });
  const chromiumInstaller = isE2E
    ? createMockChromiumInstaller()
    : createChromiumInstaller(path.join(dataDir, 'chromium'));
  const kernelRuntimeManager = isE2E
    ? createMockKernelRuntimeManager(process.execPath)
    : createKernelRuntimeManager({
        dataDir,
        settings: appSettingsService,
        environmentManifestPath: process.env.FINGERBROWSER_KERNEL_MANIFEST
      });
  const localProxyManager = new LocalProxyManager();
  const browserController = createBrowserController({
    chromiumInstaller,
    kernelRuntimeManager,
    localProxyManager,
    dataDir,
    secretBox,
    isE2E,
    serverMode,
    one1: {
      // 打包内置扩展资源目录(extraResources → resources/one1-extension)。
      staticExtensionDir: app.isPackaged
        ? path.join(process.resourcesPath, 'one1-extension')
        : path.join(app.getAppPath(), 'resources', 'one1-extension'),
      // 懒解析:launch 时才读 Local API 实际地址与 loopback token(此处仅登记闭包)。
      resolveLocalApi: () => ({ baseUrl: localApiServer.status().baseUrl, token: localApiToken.token })
    }
  });
  const localApiHost = resolveLocalApiHost(process.env.FINGERBROWSER_LOCAL_API_HOST);
  assertLocalApiExternalBindingToken(localApiHost, process.env.FINGERBROWSER_LOCAL_API_TOKEN);
  const localApiToken = resolveLocalApiToken(dataDir);
  const localApiPort = normalizeLocalApiPort(process.env.FINGERBROWSER_LOCAL_API_PORT, isE2E);
  // One1 合规风险识别:主进程带外检测服务(接 One1 开放平台 /v1)。凭证只从 env 取(不下发扩展/不硬编码)。
  const one1DetectionService = createOne1DetectionService({
    baseUrl: process.env.FINGERBROWSER_ONE1_BASE_URL ?? 'https://trademark.radarsea.com',
    getToken: () => process.env.FINGERBROWSER_ONE1_TOKEN ?? ''
  });
  const localApiServer = createLocalApiServer({
    host: localApiHost,
    port: localApiPort,
    token: localApiToken.token,
    version: () => trialService.version(),
    authStatus: () => userService.status(),
    listProfiles: () => {
      userService.requireAuthenticated();
      return profileService.listProfiles();
    },
    getProfile: (profileId) => {
      userService.requireAuthenticated();
      return profileService.getProfile(profileId);
    },
    launchProfile: async (profileId) => {
      userService.requireAuthenticated();
      return launchProfileRuntime(services, profileId);
    },
    stopProfile: async (profileId) => {
      userService.requireAuthenticated();
      return stopProfileRuntime(services, profileId);
    },
    listAuditEvents: (profileId) => {
      userService.requireAuthenticated();
      return profileService.listAuditEvents(profileId);
    },
    localProxyStatus: (profileId) => {
      userService.requireAuthenticated();
      return profileId ? [localProxyManager.statusOrStopped(profileId)] : localProxyManager.listStatuses();
    },
    pullWorkspace: () => {
      userService.requireAuthenticated();
      return syncService.pullWorkspace();
    },
    detectOne1: async (payload) => {
      userService.requireAuthenticated();
      // profile 开关校验:未开 → 不检测,扩展据此不渲染浮层(仅识别,绝不驱动自动改配)。
      const profile = payload.profileId ? profileService.getProfile(payload.profileId) : null;
      if (!profile || profile.fingerprintPolicy.one1Detection !== 'on') {
        return { enabled: false };
      }
      let result;
      try {
        result = await one1DetectionService.detect({
          brands: payload.brands,
          images: payload.images,
          nice: payload.nice,
          liveOnly: payload.liveOnly
        });
      } catch (error) {
        // /v1 错误码(invalid_key/forbidden_entitlement/quota_exceeded/未配置凭证)优雅回传,前端浮层据此提示。
        return { enabled: true, error: error instanceof Error ? error.message : 'detect_failed', brands: [], images: [] };
      }
      // 合规留痕(脱敏:只记条数与最高风险,不记品牌明文/凭证)。
      const topRisk = result.brands.reduce<string>((acc, b) => (rankRisk(b.risk) > rankRisk(acc) ? b.risk : acc), 'none');
      profileService.recordAudit(profile.id, 'ONE1_DETECT_RUN', {
        brandCount: result.brands.length,
        imageCount: result.images.length,
        topRisk
      });
      return { enabled: true, ...result };
    },
    altNamesOne1: async (payload) => {
      userService.requireAuthenticated();
      const profile = payload.profileId ? profileService.getProfile(payload.profileId) : null;
      if (!profile || profile.fingerprintPolicy.one1Detection !== 'on') {
        return { enabled: false };
      }
      return { enabled: true, ...(await one1DetectionService.altNames({ brand: payload.brand, goods: payload.goods, nice: payload.nice })) };
    }
  });

  const services: ApplicationServices = {
    dataDir,
    localApiTokenPath: localApiToken.filePath,
    secretBox,
    appSettingsService,
    userService,
    syncService,
    profileService,
    proxyPoolService,
    desktopService,
    credentialService,
    licenseService,
    googleAccountService,
    trialService,
    chromiumInstaller,
    kernelRuntimeManager,
    localProxyManager,
    localApiServer,
    browserController
  };

  return services;
}

function resolveLocalApiToken(dataDir: string): { token: string; filePath: string | null } {
  const environmentToken = process.env.FINGERBROWSER_LOCAL_API_TOKEN?.trim();
  if (environmentToken) {
    return { token: environmentToken, filePath: null };
  }

  const filePath = path.join(dataDir, 'local-api.key');
  if (existsSync(filePath)) {
    const token = readFileSync(filePath, 'utf8').trim();
    if (token) {
      return { token, filePath };
    }
  }

  const token = createLocalApiToken();
  writeFileSync(filePath, `${token}\n`, { mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Best effort on filesystems that do not support POSIX modes.
  }
  return { token, filePath };
}

function resolveEmbeddedCloudApi(): CloudApiService {
  if (embeddedCloudApi) {
    return embeddedCloudApi;
  }
  embeddedCloudApi = createCloudApiService({
    store: createMemoryCloudStore(),
    objects: createMemoryObjectStorage(),
    tokenSecret: process.env.FINGERBROWSER_CLOUD_TOKEN_SECRET ?? 'fingerbrowser-cloud-dev-token-secret'
  });
  embeddedCloudApi.bootstrapTeam({
    teamName: process.env.FINGERBROWSER_CLOUD_BOOTSTRAP_TEAM ?? 'FingerBrowser 云工作区',
    adminEmail: process.env.FINGERBROWSER_CLOUD_BOOTSTRAP_EMAIL ?? 'admin@example.test',
    adminPassword: process.env.FINGERBROWSER_CLOUD_BOOTSTRAP_PASSWORD ?? 'AdminPass123!',
    adminDisplayName: process.env.FINGERBROWSER_CLOUD_BOOTSTRAP_NAME ?? '云端管理员',
    teamKey: createTeamSyncKey()
  });
  return embeddedCloudApi;
}

function normalizeLocalApiPort(value: string | undefined, isE2E: boolean): number {
  if (!value && isE2E) {
    return 0;
  }
  const parsed = Number(value ?? '17345');
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    return 17345;
  }
  return parsed;
}
