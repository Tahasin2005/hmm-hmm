const FIRESTORE_SITE_CONFIG_URL =
  "https://firestore.googleapis.com/v1/projects/hmm-e3899/databases/ai-studio-1db84c66-9714-4593-92c0-e74c85edc7e4/documents/siteConfig/general";

const DEFAULT_SITE_URL = "https://community.klorixtech.com";

function normalizeOrigin(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return DEFAULT_SITE_URL;
    return u.origin;
  } catch (e) {
    return DEFAULT_SITE_URL;
  }
}

async function fetchConfiguredSiteUrl() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(FIRESTORE_SITE_CONFIG_URL, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return DEFAULT_SITE_URL;
    const json = await res.json();
    const val = json && json.fields && json.fields.siteUrl && json.fields.siteUrl.stringValue;
    return val ? normalizeOrigin(val) : DEFAULT_SITE_URL;
  } catch (e) {
    return DEFAULT_SITE_URL;
  }
}

module.exports = async function handler(req, res) {
  const origin = await fetchConfiguredSiteUrl();
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    "  <url>\n" +
    "    <loc>" + origin + "/</loc>\n" +
    "    <changefreq>daily</changefreq>\n" +
    "    <priority>1.0</priority>\n" +
    "  </url>\n" +
    "  <url>\n" +
    "    <loc>" + origin + "/explore.html</loc>\n" +
    "    <changefreq>daily</changefreq>\n" +
    "    <priority>0.8</priority>\n" +
    "  </url>\n" +
    "  <url>\n" +
    "    <loc>" + origin + "/register.html</loc>\n" +
    "    <changefreq>monthly</changefreq>\n" +
    "    <priority>0.7</priority>\n" +
    "  </url>\n" +
    "  <url>\n" +
    "    <loc>" + origin + "/login.html</loc>\n" +
    "    <changefreq>monthly</changefreq>\n" +
    "    <priority>0.6</priority>\n" +
    "  </url>\n" +
    "</urlset>\n";

  res.status(200);
  res.setHeader("Content-Type", "application/xml; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=300, s-maxage=300");
  res.send(xml);
};
