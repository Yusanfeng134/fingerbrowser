import { describe, expect, it, vi } from 'vitest';
import { createOne1DetectionService, normalizeRisk } from '../src/main/domain/one1-detection-service';

// 按 /v1 路径分发的假 fetch:/v1/advice 与 /v1/image-search;可注入错误码。
function mockV1(opts?: { adviceByBrand?: Record<string, unknown>; imageCount?: number; errorCode?: { status: number; code: string } }) {
  const headersSeen: Record<string, string> = {};
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    Object.assign(headersSeen, (init?.headers ?? {}) as Record<string, string>);
    if (opts?.errorCode) {
      return {
        ok: false,
        status: opts.errorCode.status,
        json: async () => ({ error: { code: opts.errorCode!.code } }),
      } as Response;
    }
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    let data: unknown = {};
    if (u.includes('/v1/advice')) {
      const q = String(body.q ?? '');
      data = opts?.adviceByBrand?.[q] ?? { advice: null };
    } else if (u.includes('/v1/image-search')) {
      data = { count: opts?.imageCount ?? 0 };
    }
    return { ok: true, status: 200, json: async () => data } as Response;
  });
  return { fetchImpl, headersSeen };
}

describe('normalizeRisk', () => {
  it('TRO 命中即高危,无关档位', () => {
    expect(normalizeRisk('可上', true)).toBe('high');
  });
  it('按 /v1 决策档位映射(规避/谨慎/可上)', () => {
    expect(normalizeRisk('规避', false)).toBe('high');
    expect(normalizeRisk('谨慎', false)).toBe('medium');
    expect(normalizeRisk('可上', false)).toBe('low');
    expect(normalizeRisk('', false)).toBe('none');
  });
});

describe('One1DetectionService.detect (接 /v1/advice + /v1/image-search)', () => {
  it('advice 归一化 + Bearer 鉴权 + image-search 计数', async () => {
    const { fetchImpl, headersSeen } = mockV1({
      adviceByBrand: {
        NIKE: { advice: { tier: '规避', signals: { tro_hit: true, conflict_count: 12 } } },
        Freshword: { advice: { tier: '可上', signals: { tro_hit: false, conflict_count: 0 } } },
      },
      imageCount: 5,
    });
    const svc = createOne1DetectionService({ baseUrl: 'https://one1.test/', getToken: () => 'one1_live_k', fetchImpl });
    const r = await svc.detect({ brands: ['NIKE', 'Freshword'], images: ['http://x/y.jpg'], nice: '9', liveOnly: true });
    expect(headersSeen.Authorization).toBe('Bearer one1_live_k');
    expect(r.brands[0]).toMatchObject({ brand: 'NIKE', risk: 'high', tro: true, count: 12 });
    expect(r.brands[1].risk).toBe('low');
    expect(r.images[0]).toMatchObject({ idx: 0, count: 5 });
    expect(r.cached).toEqual({ brands: 0, images: 0 });
  });

  it('advice 为 null(非品牌词)→ none', async () => {
    const { fetchImpl } = mockV1({ adviceByBrand: { Cable: { advice: null } } });
    const svc = createOne1DetectionService({ baseUrl: 'https://one1.test', getToken: () => 'k', fetchImpl });
    const r = await svc.detect({ brands: ['Cable'], images: [] });
    expect(r.brands[0].risk).toBe('none');
  });

  it('二次相同请求命中缓存,不再 fetch', async () => {
    const { fetchImpl } = mockV1({ adviceByBrand: { GUCCI: { advice: { tier: '规避', signals: { conflict_count: 9 } } } } });
    const svc = createOne1DetectionService({ baseUrl: 'https://one1.test', getToken: () => 'k', fetchImpl });
    await svc.detect({ brands: ['GUCCI'], images: [], nice: '9', liveOnly: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const b = await svc.detect({ brands: ['GUCCI'], images: [], nice: '9', liveOnly: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(b.cached).toEqual({ brands: 1, images: 0 });
  });

  it('缓存 TTL 过期后重新请求', async () => {
    let t = 0;
    const { fetchImpl } = mockV1({ adviceByBrand: { ROLEX: { advice: { tier: '谨慎', signals: { conflict_count: 2 } } } } });
    const svc = createOne1DetectionService({ baseUrl: 'https://one1.test', getToken: () => 'k', fetchImpl, cacheTtlMs: 1000, now: () => t });
    await svc.detect({ brands: ['ROLEX'], images: [] });
    t = 2000;
    await svc.detect({ brands: ['ROLEX'], images: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('空 token 抛错', async () => {
    const { fetchImpl } = mockV1();
    const svc = createOne1DetectionService({ baseUrl: 'https://one1.test', getToken: () => '', fetchImpl });
    await expect(svc.detect({ brands: ['X'], images: [] })).rejects.toThrow(/凭证/);
  });

  it('/v1 错误码透传(forbidden_entitlement)', async () => {
    const { fetchImpl } = mockV1({ errorCode: { status: 403, code: 'forbidden_entitlement' } });
    const svc = createOne1DetectionService({ baseUrl: 'https://one1.test', getToken: () => 'k', fetchImpl });
    await expect(svc.detect({ brands: ['NIKE'], images: [] })).rejects.toThrow('forbidden_entitlement');
  });
});

describe('One1DetectionService.altNames', () => {
  it('/v1 无备选名端点 → unsupported', async () => {
    const { fetchImpl } = mockV1();
    const svc = createOne1DetectionService({ baseUrl: 'https://one1.test', getToken: () => 'k', fetchImpl });
    const r = await svc.altNames({ brand: 'NIKE' });
    expect(r.unsupported).toBe(true);
    expect(r.alternatives).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
