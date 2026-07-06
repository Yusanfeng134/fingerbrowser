/* One1 检测 · content script:注入触发按钮 + shadow-DOM 浮层 + 结果渲染 + 备选名 CTA。
   与 One1 无直接网络往来;经 background→伴随进程带外。window.One1UI 暴露供离线测试。 */
(function () {
  const CSS = `
  :host{all:initial}
  *{box-sizing:border-box;font-family:-apple-system,"PingFang SC",Inter,sans-serif}
  .panel{width:320px;background:#fff;border:1px solid #EAECF0;border-radius:14px;box-shadow:0 16px 40px rgba(16,24,40,.18);overflow:hidden;font-size:13px;color:#101828}
  .hd{display:flex;align-items:center;justify-content:space-between;padding:11px 14px;background:#3B82F6;color:#fff;font-weight:700}
  .hd .x{cursor:pointer;opacity:.85}
  .bd{padding:12px 14px;max-height:60vh;overflow:auto}
  .muted{color:#667085}.small{font-size:11px;color:#98A2B3}
  .row{padding:9px 0;border-bottom:1px solid #F2F4F7}.row:last-child{border-bottom:0}
  .bn{font-weight:700}
  .tier{font-size:11px;font-weight:700;padding:1px 8px;border-radius:999px;margin-left:6px}
  .t-hi{background:#FEF3F2;color:#E5484D}.t-mid{background:#FFF8E7;color:#A46A11}.t-lo{background:#ECFDF3;color:#22C55E}
  .chip{font-size:10px;font-weight:700;background:#FEF3F2;color:#E5484D;padding:1px 7px;border-radius:999px;margin-left:6px}
  .cta{margin-top:6px;font-size:12px;font-weight:600;color:#3B82F6;background:#EAF2FF;border:1px solid transparent;border-radius:999px;padding:4px 11px;cursor:pointer}
  .cta:hover{border-color:#3B82F6}.cta:disabled{opacity:.6}
  .alt{margin-top:7px;padding:7px 9px;border:1px solid #EAECF0;border-radius:8px}
  .alt b{font-size:13px}.alt .c{font-size:10px;font-weight:700;color:#A46A11;background:#FFF8E7;padding:1px 7px;border-radius:999px;margin-left:6px}
  .alt .c.safe{color:#22C55E;background:#ECFDF3}
  .fb{padding:8px 14px;font-size:10px;color:#98A2B3;border-top:1px solid #F2F4F7}
  .trigger{position:fixed;top:120px;right:0;z-index:2147483646;background:#3B82F6;color:#fff;font:600 12px/1 sans-serif;padding:9px 12px;border-radius:8px 0 0 8px;box-shadow:-2px 2px 10px rgba(16,24,40,.2);cursor:pointer;border:0}
  `;

  const tierClass = (t) => /规避|高/.test(t || "") ? "t-hi" : /谨慎|中/.test(t || "") ? "t-mid" : "t-lo";
  const isRisky = (t) => /规避|高|谨慎|中/.test(t || "");
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  let host = null, shadow = null;
  function panel() {
    if (shadow) return shadow;
    host = document.createElement("div");
    host.id = "one1-detect-host";
    host.style.cssText = "position:fixed;z-index:2147483647;top:80px;right:20px";
    (document.documentElement || document.body).appendChild(host);
    shadow = host.attachShadow({ mode: "open" });
    const st = document.createElement("style"); st.textContent = CSS; shadow.appendChild(st);
    const p = document.createElement("div"); p.className = "panel";
    p.innerHTML = '<div class="hd"><span>🛡 One1 检测</span><span class="x">✕</span></div><div class="bd"></div><div class="fb">风险提示,非法律意见;撞标≠侵权。检测经本地伴随进程带外。</div>';
    shadow.appendChild(p);
    p.querySelector(".x").addEventListener("click", () => { host.style.display = "none"; });
    return shadow;
  }
  function show() { panel(); host.style.display = ""; }
  function body(html) { panel().querySelector(".bd").innerHTML = html; }

  function renderResult(data, extraction) {
    if (!data || data.ok === false) { body('<div class="muted">' + esc((data && data.error) || "检测不可用,请确认伴随进程已运行") + "</div>"); return; }
    const brands = data.brands || [], images = data.images || [];
    if (!brands.length && !images.length) { body('<div class="muted">未从本页识别到品牌或商品图</div>'); return; }
    let h = "";
    brands.forEach((b) => {
      const tier = (b.advice && b.advice.tier) || "";
      h += '<div class="row"><span class="bn">' + esc(b.brand) + '</span>' +
        (tier ? '<span class="tier ' + tierClass(tier) + '">' + esc(tier) + "</span>" : "") +
        (b.tro ? '<span class="chip">TRO</span>' : "") +
        ' <span class="small">命中 ' + (b.count || 0) + " 处</span>";
      if (isRisky(tier)) h += '<div><button class="cta" data-alt="' + esc(b.brand) + '">✨ 生成更安全的名字</button><div class="altbox"></div></div>';
      h += "</div>";
    });
    images.forEach((im, i) => {
      h += '<div class="row"><span class="bn">商品图 ' + (im.idx != null ? im.idx + 1 : i + 1) + "</span>" +
        (im.error ? ' <span class="small">' + esc(im.error) + "</span>" : ' <span class="small">相似撞图 ' + (im.count || 0) + " 处</span>") + "</div>";
    });
    body(h);
    if (data.cached && (data.cached.brands || data.cached.images)) {
      panel().querySelector(".bd").insertAdjacentHTML("beforeend", '<div class="small" style="margin-top:8px">部分结果来自缓存</div>');
    }
    wireAlt(extraction);
  }

  function wireAlt(extraction) {
    panel().querySelectorAll("[data-alt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const brand = btn.getAttribute("data-alt");
        const box = btn.parentNode.querySelector(".altbox");
        btn.disabled = true; box.innerHTML = '<div class="small">生成中…</div>';
        sendMsg({ type: "one1-altnames", brand: brand, goods: "", nice: (extraction && extraction.nice) || "" }, (resp) => {
          btn.disabled = false; renderAlt(box, resp);
        });
      });
    });
  }
  function renderAlt(box, resp) {
    if (!resp || resp.ok === false) { box.innerHTML = '<div class="small">' + esc((resp && resp.error) || "AI 暂不可用") + "</div>"; return; }
    const alts = resp.alternatives || [];
    if (!alts.length) { box.innerHTML = '<div class="small">未生成备选名</div>'; return; }
    box.innerHTML = alts.map((a) => {
      const c = a.conflicts;
      return '<div class="alt"><b>' + esc(a.name) + '</b><span class="c' + (c === 0 ? " safe" : "") + '">' + (c == null ? "—" : c + " 撞标") + "</span><div class=\"small\">" + esc(a.rationale || "") + "</div></div>";
    }).join("");
  }

  function sendMsg(msg, cb) {
    try { chrome.runtime.sendMessage(msg, cb); }
    catch (e) { cb({ ok: false, error: "扩展上下文不可用" }); }
  }

  function runDetection() {
    show(); body('<div class="muted">检测中…</div>');
    const ex = (window.One1Adapters ? window.One1Adapters.extract(document) : { brands: [], images: [] });
    ex.nice = ex.nice || "";
    sendMsg({ type: "one1-detect", payload: { brands: ex.brands, images: ex.images, nice: ex.nice, live_only: true } },
      (resp) => renderResult(resp, ex));
  }

  function mountTrigger() {
    if (document.getElementById("one1-trigger-btn")) return;
    const b = document.createElement("button");
    b.id = "one1-trigger-btn"; b.className = "trigger"; b.textContent = "🛡 One1 检测";
    // trigger 自己也隔离样式:用行内 style 兜底(不进 shadow,置于页面角落)
    b.setAttribute("style", "position:fixed;top:120px;right:0;z-index:2147483646;background:#3B82F6;color:#fff;font:600 12px/1 sans-serif;padding:9px 12px;border:0;border-radius:8px 0 0 8px;box-shadow:-2px 2px 10px rgba(16,24,40,.2);cursor:pointer");
    b.addEventListener("click", runDetection);
    (document.body || document.documentElement).appendChild(b);
  }

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((m) => { if (m && m.type === "one1-trigger") runDetection(); });
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountTrigger); else mountTrigger();
  }

  window.One1UI = { renderResult, renderAlt, runDetection, mountTrigger, panel, show };
})();
