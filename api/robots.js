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
  const txt =
    "User-agent: *\n" +
    "Disallow: /admin\n" +
    "Disallow: /admin.html\n" +
    "Disallow: /inspect\n" +
    "Disallow: /settings\n" +
    "Disallow: /settings.html\n" +
    "Disallow: /messages\n" +
    "Disallow: /messages.html\n" +
    "Disallow: /notifications\n" +
    "Disallow: /notifications.html\n" +
    "Disallow: /forgot-password\n" +
    "Disallow: /forgot-password.html\n" +
    "Disallow: /api/\n\n" +
    "Allow: /\n" +
    "Allow: /explore\n" +
    "Allow: /login\n" +
    "Allow: /register\n" +
    "Allow: /assets/\n\n" +
    "Sitemap: " + origin + "/sitemap.xml\n";

  res.status(200);
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=300, s-maxage=300");
  res.send(txt);
};
