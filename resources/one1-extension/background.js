/* One1 合规风险识别 · 内置版 background(service worker)。
   经 Local API loopback(127.0.0.1)调主进程带外检测;One1 凭证只在主进程,这里仅持 loopback token。
   把主进程 One1DetectionService 结果({brand,tier,risk,tro,count})映射回浮层期望结构({advice:{tier}})。 */
try { importScripts('one1-config.js'); } catch (e) { /* 未生成配置则不可用 */ }
const CFG = (self.ONE1_CONFIG || {});

async function callLocalApi(path, payload) {
  if (!CFG.baseUrl || !CFG.token) return { ok: false, error: '未配置本地检测服务' };
  try {
    const res = await fetch(CFG.baseUrl + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + CFG.token },
      body: JSON.stringify(Object.assign({ profileId: CFG.profileId }, payload))
    });
    const body = await res.json();
    return body && body.data ? body.data : { ok: false, error: 'HTTP ' + res.status };
  } catch (e) { return { ok: false, error: String(e) }; }
}

var ERR_TEXT = {
  forbidden_entitlement: '该能力需升级套餐（Pro/Enterprise）',
  quota_exceeded: '本月配额已用尽，下月自动恢复',
  invalid_key: 'API Key 无效，请检查配置'
};
function mapDetect(data) {
  if (!data || data.enabled === false) return { ok: false, error: '该环境未开启合规风险识别' };
  if (data.error) return { ok: false, error: ERR_TEXT[data.error] || ('检测失败：' + data.error) };
  return {
    ok: true,
    brands: (data.brands || []).map(function (b) {
      return { brand: b.brand, advice: { tier: b.tier }, tro: b.tro, count: b.count };
    }),
    images: data.images || [],
    cached: data.cached || { brands: 0, images: 0 }
  };
}

chrome.runtime.onMessage.addListener(function (req, sender, sendResponse) {
  if (!req || !req.type) return;
  if (req.type === 'one1-detect') {
    callLocalApi('/v1/one1/detect', req.payload || {}).then(function (d) { sendResponse(mapDetect(d)); });
    return true;
  }
  if (req.type === 'one1-altnames') {
    callLocalApi('/v1/one1/altnames', { brand: req.brand, goods: req.goods, nice: req.nice }).then(function (d) {
      if (!d || d.enabled === false) { sendResponse({ ok: false, error: '未开启' }); return; }
      if (d.unsupported) { sendResponse({ ok: false, error: '当前平台暂不支持备选名生成' }); return; }
      sendResponse({ ok: true, alternatives: d.alternatives || [], disclaimer: d.disclaimer || '' });
    });
    return true;
  }
});
