import { afterEach, describe, expect, it } from 'vitest';
import type { AuthStatus, LaunchResult, ProfileDetails, StopResult } from '../src/shared/types';
import {
  createLocalApiServer,
  type LocalApiOne1DetectRequest,
  type LocalApiServerStatus,
} from '../src/main/domain/local-api';

const servers: Array<{ stop: () => Promise<void>; status: () => LocalApiServerStatus }> = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.stop();
  }
});

function authStatus(): AuthStatus {
  return {
    bootstrapped: true,
    authenticated: true,
    currentUser: {
      id: 'user-1',
      email: 'admin@example.test',
      displayName: '管理员',
      role: 'admin',
      status: 'active',
      createdAt: '2026-05-03T00:00:00.000Z',
      updatedAt: '2026-05-03T00:00:00.000Z',
      lastLoginAt: '2026-05-03T00:00:00.000Z',
    },
  };
}

const baseOptions = {
  host: '127.0.0.1',
  port: 0,
  token: 'tk',
  version: () => ({ version: '0.1.0', channel: 'trial' as const, releaseUrl: 'https://example.test/r' }),
  authStatus,
  listProfiles: (): ProfileDetails[] => [],
  getProfile: (): ProfileDetails => {
    throw new Error('unused');
  },
  launchProfile: async (profileId: string): Promise<LaunchResult> => ({
    profileId,
    pid: 1,
    runtimeChannel: 'official' as const,
    status: 'running' as const,
  }),
  stopProfile: async (profileId: string): Promise<StopResult> => ({ profileId, status: 'closed' as const }),
  listAuditEvents: () => [],
  localProxyStatus: () => [],
  pullWorkspace: async () => ({ profiles: 0, credentials: 0, auditEvents: 0 }),
};

describe('local API · One1 detection bridge', () => {
  it('POST /v1/one1/detect 需鉴权 + 透传 body 给 detectOne1', async () => {
    let received: LocalApiOne1DetectRequest | null = null;
    const server = createLocalApiServer({
      ...baseOptions,
      detectOne1: async (payload) => {
        received = payload;
        return { enabled: true, brands: [{ brand: 'NIKE', risk: 'high' }], images: [] };
      },
    });
    servers.push(server);
    await server.start();
    const baseUrl = server.status().baseUrl;

    const unauth = await fetch(`${baseUrl}/v1/one1/detect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: 'p1', brands: ['NIKE'] }),
    });
    expect(unauth.status).toBe(401);

    const res = await fetch(`${baseUrl}/v1/one1/detect`, {
      method: 'POST',
      headers: { authorization: 'Bearer tk', 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: 'p1', brands: ['NIKE', ' '], images: ['x'], nice: '25', liveOnly: true }),
    });
    const body = (await res.json()) as { data: { enabled: boolean; brands: unknown[] } };
    expect(res.status).toBe(200);
    expect(body.data.enabled).toBe(true);
    expect(received).toMatchObject({ profileId: 'p1', brands: ['NIKE', ' '], images: ['x'], nice: '25', liveOnly: true });
  });

  it('未注入 detectOne1 时该路由 404', async () => {
    const server = createLocalApiServer({ ...baseOptions });
    servers.push(server);
    await server.start();
    const res = await fetch(`${server.status().baseUrl}/v1/one1/detect`, {
      method: 'POST',
      headers: { authorization: 'Bearer tk', 'content-type': 'application/json' },
      body: JSON.stringify({ brands: [] }),
    });
    expect(res.status).toBe(404);
  });
});
