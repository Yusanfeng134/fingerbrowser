import { describe, expect, it, vi } from 'vitest';
import {
  createOne1DetectionService,
  normalizeRisk,
} from '../src/main/domain/one1-detection-service';

function mockFetch(handler: (url: string, body: unknown, headers: Record<string, string>) => unknown) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const data = handler(String(url), body, headers);
    return {
      ok: true,
      status: 200,
      json: async () => data,
    } as Response;
  });
}

describe('normalizeRisk', () => {
  it('TRO 命中即高危,无关档位', () => {
    expect(normalizeRisk('放行', true)).toBe('high');
  });
  it('按决策档位映射', () => {
    expect(normalizeRisk('规避', false)).toBe('high');
    expect(normalizeRisk('谨慎', false)).toBe('medium');
    expect(normalizeRisk('放行', false)).toBe('low');
    expect(normalizeRisk('', false)).toBe('none');
  });
});

describe('One1DetectionService.detect', () => {
  it('归一化风险 + 携带 X-API-Key + 图 idx 重映射回原位', async () => {
    let sentHeaders: Record<string, string> = {};
    const fetchImpl = mockFetch((url, _body, headers) => {
      sentHeaders = headers;
      expect(url).toContain('/api/detect/batch');
      return {
        brands: [
          { brand: 'NIKE', advice: { tier: '放行' }, tro: true, count: 3 },
          { brand: 'Ab', advice: { tier: '放行' }, tro: false, count: 1 },
        ],
        images: [{ idx: 0, count: 5 }],
      };
    });
    const svc = createOne1DetectionService({ baseUrl: 'http://one1.test/', getToken: () => 'k1', fetchImpl });
    const r = await svc.detect({ brands: ['NIKE', 'Ab'], images: ['http://x/y.jpg'], nice: '25', liveOnly: true });
    expect(sentHeaders['X-API-Key']).toBe('k1');
    expect(r.brands[0]).toMatchObject({ brand: 'NIKE', risk: 'high', tro: true, count: 3 });
    expect(r.brands[1].risk).toBe('low');
    expect(r.images[0]).toMatchObject({ idx: 0, count: 5 });
    expect(r.cached).toEqual({ brands: 0, images: 0 });
  });

  it('二次相同请求命中缓存,不再 fetch', async () => {
    const fetchImpl = mockFetch(() => ({ brands: [{ brand: 'GUCCI', advice: { tier: '规避' }, tro: false, count: 9 }], images: [] }));
    const svc = createOne1DetectionService({ baseUrl: 'http://one1.test', getToken: () => 'k', fetchImpl });
    const a = await svc.detect({ brands: ['GUCCI'], images: [], nice: '25', liveOnly: true });
    expect(a.brands[0].risk).toBe('high');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const b = await svc.detect({ brands: ['GUCCI'], images: [], nice: '25', liveOnly: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1); // 未再调用
    expect(b.cached).toEqual({ brands: 1, images: 0 });
  });

  it('缓存 TTL 过期后重新上送', async () => {
    let t = 0;
    const fetchImpl = mockFetch(() => ({ brands: [{ brand: 'ROLEX', advice: { tier: '谨慎' }, tro: false, count: 2 }], images: [] }));
    const svc = createOne1DetectionService({ baseUrl: 'http://one1.test', getToken: () => 'k', fetchImpl, cacheTtlMs: 1000, now: () => t });
    await svc.detect({ brands: ['ROLEX'], images: [] });
    t = 2000;
    await svc.detect({ brands: ['ROLEX'], images: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('空 token 抛错', async () => {
    const svc = createOne1DetectionService({ baseUrl: 'http://one1.test', getToken: () => '', fetchImpl: mockFetch(() => ({})) });
    await expect(svc.detect({ brands: ['X'], images: [] })).rejects.toThrow(/凭证/);
  });
});

describe('One1DetectionService.altNames', () => {
  it('返回备选名 + 免责', async () => {
    const fetchImpl = mockFetch((url) => {
      expect(url).toContain('/api/ai/altnames');
      return { alternatives: [{ name: 'LUNORA', conflicts: 0, rationale: '独特' }], disclaimer: '仅供参考' };
    });
    const svc = createOne1DetectionService({ baseUrl: 'http://one1.test', getToken: () => 'k', fetchImpl });
    const r = await svc.altNames({ brand: 'NIKE', nice: '25' });
    expect(r.alternatives[0]).toMatchObject({ name: 'LUNORA', conflicts: 0 });
    expect(r.disclaimer).toBe('仅供参考');
  });
});
