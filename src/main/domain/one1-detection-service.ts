// One1 商标合规风险识别 · 主进程带外检测服务(接 One1 开放平台 /v1)。
// 定位:合规风险预警(识别商品是否可能触碰他人商标),非平台规避/反风控。仅返回风险信息,不驱动任何自动改配。
// 带外:主进程走系统网络直连 One1 /v1,与各 profile 代理链路解耦;One1 凭证只在主进程(经 getToken),不下发扩展。
// 平台:https://trademark.radarsea.com,鉴权 Authorization: Bearer one1_live_*。
//   brands → POST /v1/advice(权重3,Pro+);images → POST /v1/image-search(权重5,Pro+)。
//   注:/v1 无「更安全备选名」端点,altNames 返回 unsupported(优雅降级)。

export type One1RiskLevel = 'none' | 'low' | 'medium' | 'high';

export interface One1DetectInput {
  brands: string[];
  images: string[];
  nice?: string;
  liveOnly?: boolean;
}

export interface One1BrandRisk {
  brand: string;
  tier: string;
  risk: One1RiskLevel;
  tro: boolean;
  count: number;
}

export interface One1ImageRisk {
  idx: number;
  count: number;
  error?: string;
}

export interface One1DetectResult {
  brands: One1BrandRisk[];
  images: One1ImageRisk[];
  cached: { brands: number; images: number };
}

export interface One1AltName {
  name: string;
  conflicts: number | null;
  rationale: string;
}

export interface One1AltNamesResult {
  alternatives: One1AltName[];
  disclaimer: string;
  unsupported?: boolean;
}

export interface One1DetectionService {
  detect(input: One1DetectInput): Promise<One1DetectResult>;
  altNames(input: { brand: string; goods?: string; nice?: string }): Promise<One1AltNamesResult>;
}

interface CreateOne1DetectionServiceOptions {
  baseUrl: string;
  // 从 SecretBox/env 取的 One1 API key(one1_live_*);每次取用,永不落日志/不下发扩展。
  getToken: () => string;
  fetchImpl?: typeof fetch;
  cacheTtlMs?: number;
  now?: () => number;
}

const MAX_BRANDS = 20;
const MAX_IMAGES = 8;
const DEFAULT_TTL_MS = 30 * 60 * 1000;

interface AdviceResponse {
  advice: {
    tier?: string;
    signals?: { tro_hit?: boolean; conflict_count?: number };
  } | null;
}

interface ImageSearchResponse {
  count?: number;
}

// 风险归一化:TRO 命中即高危;否则按决策档位(规避/谨慎/可上)。仅识别,不做任何规避。
export function normalizeRisk(tier: string, tro: boolean): One1RiskLevel {
  if (tro) return 'high';
  if (/规避|高/.test(tier)) return 'high';
  if (/谨慎|中/.test(tier)) return 'medium';
  if (/可上|放行|低/.test(tier)) return 'low';
  return 'none';
}

export function createOne1DetectionService(
  options: CreateOne1DetectionServiceOptions,
): One1DetectionService {
  const fetchImpl = options.fetchImpl ?? fetch;
  const ttl = options.cacheTtlMs ?? DEFAULT_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const base = options.baseUrl.replace(/\/+$/, '');
  const brandCache = new Map<string, { at: number; value: One1BrandRisk }>();
  const imageCache = new Map<string, { at: number; value: { count: number } }>();

  function cacheGet<T>(store: Map<string, { at: number; value: T }>, key: string): T | null {
    const hit = store.get(key);
    if (!hit) return null;
    if (now() - hit.at > ttl) {
      store.delete(key);
      return null;
    }
    return hit.value;
  }

  async function postJson<T>(path: string, body: unknown): Promise<T> {
    const token = options.getToken();
    if (!token) throw new Error('One1 未配置凭证(getToken 为空)');
    const res = await fetchImpl(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      // /v1 统一错误体 { error: { code, message } };抛出 code 供上层区分(invalid_key/forbidden_entitlement/quota_exceeded)。
      let code = `http_${res.status}`;
      try {
        const parsed = (await res.json()) as { error?: { code?: string } };
        if (parsed.error?.code) code = parsed.error.code;
      } catch {
        // 忽略解析失败,回落 http_<status>
      }
      throw new Error(code);
    }
    return (await res.json()) as T;
  }

  async function fetchBrand(brand: string, nice: string, live: boolean): Promise<One1BrandRisk> {
    const data = await postJson<AdviceResponse>('/v1/advice', {
      q: brand,
      ...(nice ? { nice } : {}),
      live: live ? '1' : '0',
    });
    const advice = data.advice;
    if (!advice) {
      return { brand, tier: '', risk: 'none', tro: false, count: 0 };
    }
    const tier = advice.tier ?? '';
    const tro = Boolean(advice.signals?.tro_hit);
    return { brand, tier, risk: normalizeRisk(tier, tro), tro, count: advice.signals?.conflict_count ?? 0 };
  }

  async function fetchImage(image: string, nice: string, live: boolean): Promise<{ count: number }> {
    const target = String(image).startsWith('http') ? { url: image } : { image_b64: image };
    const data = await postJson<ImageSearchResponse>('/v1/image-search', {
      ...target,
      ...(nice ? { nice } : {}),
      live: live ? '1' : '0',
    });
    return { count: data.count ?? 0 };
  }

  return {
    async detect(input: One1DetectInput): Promise<One1DetectResult> {
      const nice = input.nice ?? '';
      const live = Boolean(input.liveOnly);
      const liveKey = live ? '1' : '0';
      const brands = input.brands.map((b) => b.trim()).filter(Boolean).slice(0, MAX_BRANDS);
      const images = input.images.filter(Boolean).slice(0, MAX_IMAGES);
      let cachedBrands = 0;
      let cachedImages = 0;

      const brandResults = await Promise.all(
        brands.map(async (brand) => {
          const key = `${brand.toLowerCase()}|${nice}|${liveKey}`;
          const hit = cacheGet(brandCache, key);
          if (hit) {
            cachedBrands += 1;
            return hit;
          }
          const value = await fetchBrand(brand, nice, live);
          brandCache.set(key, { at: now(), value });
          return value;
        }),
      );

      const imageResults = await Promise.all(
        images.map(async (image, idx) => {
          const key = `${image}|${nice}|${liveKey}`;
          const hit = cacheGet(imageCache, key);
          if (hit) {
            cachedImages += 1;
            return { idx, count: hit.count };
          }
          const value = await fetchImage(image, nice, live);
          imageCache.set(key, { at: now(), value });
          return { idx, count: value.count };
        }),
      );

      return {
        brands: brandResults,
        images: imageResults,
        cached: { brands: cachedBrands, images: cachedImages },
      };
    },

    // One1 /v1 平台暂无「更安全备选名」端点;优雅降级(前端据此不渲染备选名)。
    async altNames(): Promise<One1AltNamesResult> {
      return { alternatives: [], disclaimer: '', unsupported: true };
    },
  };
}
