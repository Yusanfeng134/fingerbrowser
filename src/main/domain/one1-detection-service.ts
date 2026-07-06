// One1 商标合规风险识别 · 主进程带外检测服务。
// 定位:合规风险预警(识别商品是否可能触碰他人商标),非平台规避/反风控。仅返回风险信息,不驱动任何自动改配。
// 带外:主进程走系统网络直连 One1 后端,与各 profile 代理链路解耦;One1 凭证只在主进程(经 getToken),不下发扩展。
// 由 one1-detect-browser 的 Python 伴随进程逻辑平移(缓存 + 未命中上送 + altnames)。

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
}

export interface One1DetectionService {
  detect(input: One1DetectInput): Promise<One1DetectResult>;
  altNames(input: { brand: string; goods?: string; nice?: string }): Promise<One1AltNamesResult>;
}

interface CreateOne1DetectionServiceOptions {
  baseUrl: string;
  // 从 SecretBox 解出的 One1 API key;每次取用,永不落日志/不下发扩展。
  getToken: () => string;
  fetchImpl?: typeof fetch;
  cacheTtlMs?: number;
  now?: () => number;
}

const MAX_BRANDS = 20;
const MAX_IMAGES = 8;
const DEFAULT_TTL_MS = 30 * 60 * 1000;

interface BatchBrand {
  brand: string;
  advice?: { tier?: string };
  tro?: boolean;
  count?: number;
}
interface BatchImage {
  idx: number;
  count?: number;
  error?: string;
}
interface BatchResponse {
  brands?: BatchBrand[];
  images?: BatchImage[];
}

// 风险归一化:TRO 命中即高危;否则按决策档位。仅识别,不做任何规避。
export function normalizeRisk(tier: string, tro: boolean): One1RiskLevel {
  if (tro) return 'high';
  if (/规避|高/.test(tier)) return 'high';
  if (/谨慎|中/.test(tier)) return 'medium';
  if (/放行|低/.test(tier)) return 'low';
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
  const imageCache = new Map<string, { at: number; value: One1ImageRisk }>();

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
      headers: { 'Content-Type': 'application/json', 'X-API-Key': token },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`One1 ${path} HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  return {
    async detect(input: One1DetectInput): Promise<One1DetectResult> {
      const nice = input.nice ?? '';
      const liveOnly = Boolean(input.liveOnly);
      const brands = input.brands.map((b) => b.trim()).filter(Boolean).slice(0, MAX_BRANDS);
      const images = input.images.filter(Boolean).slice(0, MAX_IMAGES);
      const bKey = (b: string): string => `${b.toLowerCase()}|${nice}|${liveOnly ? 1 : 0}`;
      const iKey = (img: string): string => `${img}|${nice}|${liveOnly ? 1 : 0}`;

      const brandOut: Array<One1BrandRisk | null> = brands.map((b) => cacheGet(brandCache, bKey(b)));
      const imageOut: Array<One1ImageRisk | null> = images.map((img) => cacheGet(imageCache, iKey(img)));
      const missBrands: string[] = [];
      const missBrandIdx: number[] = [];
      brands.forEach((b, i) => {
        if (brandOut[i] === null) {
          missBrands.push(b);
          missBrandIdx.push(i);
        }
      });
      const missImages: string[] = [];
      const missImageIdx: number[] = [];
      images.forEach((img, i) => {
        if (imageOut[i] === null) {
          missImages.push(img);
          missImageIdx.push(i);
        }
      });

      if (missBrands.length > 0 || missImages.length > 0) {
        const resp = await postJson<BatchResponse>('/api/detect/batch', {
          brands: missBrands,
          images: missImages,
          nice,
          live_only: liveOnly,
        });
        (resp.brands ?? []).forEach((item, j) => {
          if (j >= missBrandIdx.length) return;
          const oi = missBrandIdx[j];
          const tier = item.advice?.tier ?? '';
          const tro = Boolean(item.tro);
          const value: One1BrandRisk = {
            brand: brands[oi],
            tier,
            risk: normalizeRisk(tier, tro),
            tro,
            count: item.count ?? 0,
          };
          brandOut[oi] = value;
          brandCache.set(bKey(brands[oi]), { at: now(), value });
        });
        (resp.images ?? []).forEach((item) => {
          if (typeof item.idx !== 'number' || item.idx < 0 || item.idx >= missImageIdx.length) return;
          const oi = missImageIdx[item.idx];
          const value: One1ImageRisk = { idx: oi, count: item.count ?? 0, error: item.error };
          imageOut[oi] = value;
          imageCache.set(iKey(images[oi]), { at: now(), value });
        });
      }

      return {
        brands: brandOut.filter((b): b is One1BrandRisk => b !== null),
        images: imageOut.filter((i): i is One1ImageRisk => i !== null),
        cached: {
          brands: brands.length - missBrands.length,
          images: images.length - missImages.length,
        },
      };
    },

    async altNames(input): Promise<One1AltNamesResult> {
      const data = await postJson<{ alternatives?: One1AltName[]; disclaimer?: string }>(
        '/api/ai/altnames',
        { brand: input.brand, goods: input.goods ?? '', nice: input.nice ?? '' },
      );
      return {
        alternatives: (data.alternatives ?? []).map((a) => ({
          name: String(a.name ?? ''),
          conflicts: a.conflicts ?? null,
          rationale: String(a.rationale ?? ''),
        })),
        disclaimer: data.disclaimer ?? '',
      };
    },
  };
}
