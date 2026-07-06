/* One1 检测 · 站点采集适配器(版本化选择器)。extract(document) → {platform, brands, images, url}。 */
(function () {
  function clean(s) { return (s == null ? "" : String(s)).replace(/\s+/g, " ").trim(); }
  function pushUniq(arr, s, max) { s = clean(s); if (s && s.length >= 2 && s.length <= (max || 40) && arr.indexOf(s) < 0) arr.push(s); }

  const Adapters = {
    extract(doc) {
      doc = doc || document;
      const host = ((doc.location || location).hostname) || "";
      if (/amazon\./i.test(host)) return this.amazon(doc);
      return this.generic(doc);
    },

    amazon(doc) {
      const brands = [], images = [];
      const byline = doc.getElementById("bylineInfo");
      if (byline) {
        const t = clean(byline.textContent);
        const m = t.match(/Visit the (.+?) Store/i) || t.match(/Brand[:：]\s*(.+)/i);
        pushUniq(brands, m ? m[1] : t);
      }
      const cell = doc.querySelector("tr.po-brand td.a-span9, tr.po-brand .po-break-word");
      if (cell) pushUniq(brands, cell.textContent);
      const li = doc.getElementById("landingImage") || doc.querySelector("#imgTagWrapperId img, #main-image");
      if (li) { const s = li.getAttribute("data-old-hires") || li.getAttribute("src"); if (s) images.push(s); }
      return { platform: "amazon", brands: brands, images: images, url: (doc.location || location).href };
    },

    generic(doc) {
      const brands = [], images = [];
      const og = doc.querySelector('meta[property="og:site_name"], meta[name="application-name"]');
      if (og && og.getAttribute("content")) pushUniq(brands, og.getAttribute("content"));
      const h1 = doc.querySelector("h1");
      if (h1) pushUniq(brands, clean(h1.textContent).split(" ")[0]);
      const ogimg = doc.querySelector('meta[property="og:image"]');
      if (ogimg && ogimg.getAttribute("content")) images.push(ogimg.getAttribute("content"));
      return { platform: "generic", brands: brands, images: images, url: (doc.location || location).href };
    }
  };
  (typeof window !== "undefined" ? window : globalThis).One1Adapters = Adapters;
})();
