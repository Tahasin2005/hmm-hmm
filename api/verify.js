const FIRESTORE_SITE_CONFIG_URL =
  "https://firestore.googleapis.com/v1/projects/hmm-e3899/databases/ai-studio-1db84c66-9714-4593-92c0-e74c85edc7e4/documents/siteConfig/general";

const DEFAULT_VERIFY_FILE = "googlec18b4a09197a7a63.html";
const SAFE_VERIFY_FILE_RE = /^google[a-zA-Z0-9]{8,40}\.html$/;

async function fetchConfiguredVerifyFile() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(FIRESTORE_SITE_CONFIG_URL, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return "";
    const json = await res.json();
    const val = json && json.fields && json.fields.googleVerifyFile && json.fields.googleVerifyFile.stringValue;
    return typeof val === "string" ? val.trim() : "";
  } catch (e) {
    return "";
  }
}

module.exports = async function handler(req, res) {
  const rawFile = (req.query && req.query.file ? String(req.query.file) : "").trim();
  if (!SAFE_VERIFY_FILE_RE.test(rawFile)) {
    res.status(404).setHeader("Content-Type", "text/plain; charset=utf-8");
    res.send("Not found");
    return;
  }

  const configured = await fetchConfiguredVerifyFile();
  const isAllowed =
    rawFile === DEFAULT_VERIFY_FILE ||
    (configured && SAFE_VERIFY_FILE_RE.test(configured) && rawFile === configured);

  if (!isAllowed) {
    res.status(404).setHeader("Content-Type", "text/plain; charset=utf-8");
    res.send("Verification file not configured");
    return;
  }

  res.status(200);
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=60, s-maxage=60");
  res.send("google-site-verification: " + rawFile);
};
