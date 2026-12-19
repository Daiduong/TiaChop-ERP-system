// server/wordpress.js - Tích hợp WordPress REST API (tự động đăng bài chuẩn SEO từ AI Fanpage sang website intiachop.com)
const fs = require('fs');
const path = require('path');
const { db } = require('./db');
const { encryptSecret, decryptSecret } = require('./crypto_vault');
const gdrive = require('./gdrive');

// Khởi tạo cấu hình mặc định trong bảng settings
(function initWpSettings() {
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  ins.run('wp_auto_publish_enabled', '0');
  ins.run('wp_site_url', 'https://www.intiachop.com');
  ins.run('wp_username', '');
  ins.run('wp_app_password', '');
  ins.run('wp_default_category_id', '');
  ins.run('wp_default_status', 'publish'); // publish | draft
})();

function getWordPressConfig() {
  const rows = db.prepare(`
    SELECT key, value FROM settings
    WHERE key LIKE 'wp_%' OR key IN ('company_name', 'company_hotline', 'company_email', 'company_address', 'company_website')
  `).all();
  const cfg = {};
  rows.forEach(r => { cfg[r.key] = r.value; });
  return {
    enabled: cfg.wp_auto_publish_enabled === '1',
    site_url: String(cfg.wp_site_url || 'https://www.intiachop.com').trim().replace(/\/+$/, ''),
    username: String(cfg.wp_username || '').trim(),
    app_password: decryptSecret(String(cfg.wp_app_password || '').trim()),
    default_category_id: String(cfg.wp_default_category_id || '').trim(),
    default_status: cfg.wp_default_status === 'draft' ? 'draft' : 'publish',
    categories: (() => {
      try { return JSON.parse(cfg.wp_categories_cache_json || '[]'); } catch (_) { return []; }
    })(),
    company_name: cfg.company_name || 'Công ty TNHH TM DV In Tia Chớp',
    company_hotline: cfg.company_hotline || '0917 667 937',
    company_email: cfg.company_email || 'in@intiachop.com',
    company_address: cfg.company_address || '233B Phan Văn Trị, Phường 11, Quận Bình Thạnh, TP. Hồ Chí Minh',
    company_website: cfg.company_website || 'https://www.intiachop.com'
  };
}

function saveWordPressConfig(payload = {}) {
  const up = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  db.transaction(() => {
    if (payload.enabled !== undefined) up.run('wp_auto_publish_enabled', payload.enabled ? '1' : '0');
    if (payload.site_url !== undefined) {
      const cleanUrl = String(payload.site_url || '').trim().replace(/\/+$/, '');
      if (cleanUrl) up.run('wp_site_url', cleanUrl);
    }
    if (payload.username !== undefined) up.run('wp_username', String(payload.username || '').trim());
    if (payload.app_password !== undefined && String(payload.app_password).trim() !== '') {
      up.run('wp_app_password', encryptSecret(String(payload.app_password).trim()));
    }
    if (payload.default_category_id !== undefined) up.run('wp_default_category_id', String(payload.default_category_id || '').trim());
    if (payload.default_status !== undefined) up.run('wp_default_status', payload.default_status === 'draft' ? 'draft' : 'publish');
  })();
  return getWordPressConfig();
}

function buildAuthHeader(username, appPassword) {
  const cleanPass = String(appPassword || '').replace(/\s+/g, '');
  return 'Basic ' + Buffer.from(`${username}:${cleanPass}`).toString('base64');
}

// Tự theo dõi redirect (VD: www -> non-www hoặc https -> http) mà VẪN GIỮ NGUYÊN header Authorization!
async function wpFetch(url, options = {}, maxRedirects = 3) {
  let currentUrl = url;
  for (let i = 0; i <= maxRedirects; i++) {
    const res = await fetch(currentUrl, { ...options, redirect: 'manual' });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) return res;
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }
    return res;
  }
  return fetch(currentUrl, options);
}

function toVietnameseSlug(text = '') {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 85);
}

function escHtml(s = '') {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// Chuyển bài Facebook thành bài Blog WordPress chuẩn SEO (có H2, bullet list, meta excerpt, slug sạch & khối NAP Local SEO)
function buildSeoHtmlFromFanpagePost(post, cfg = null) {
  const C = cfg || getWordPressConfig();
  const title = String(post.title || 'Bài viết In Tia Chớp').trim();
  const rawContent = String(post.content || '').trim();
  const lines = rawContent.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  const htmlParts = [];
  let bulletBuf = [];
  const flushBullets = () => {
    if (!bulletBuf.length) return;
    htmlParts.push(`<ul>\n${bulletBuf.map(b => `  <li>${escHtml(b)}</li>`).join('\n')}\n</ul>`);
    bulletBuf = [];
  };

  for (const line of lines) {
    // Bỏ qua dòng phân cách trang trí thuần ký tự
    if (/^[─━\-_=]{4,}$/.test(line)) continue;
    // Gặp dòng dạng bullet (•, -, ✔, ✅, 👉) -> gom thành danh sách <ul> chuẩn SEO
    if (/^([•\-\*]|✔|✅|🔹|🔸|▪️)\s+/.test(line)) {
      bulletBuf.push(line.replace(/^([•\-\*]|✔|✅|🔹|🔸|▪️)\s+/, '').trim());
    } else {
      flushBullets();
      htmlParts.push(`<p>${escHtml(line)}</p>`);
    }
  }
  flushBullets();

  // Khối CTA & Local SEO NAP (Name - Address - Phone) đồng nhất với Google Business Profile
  htmlParts.push(
    `<hr />\n` +
    `<h2>Liên hệ đặt in nhanh &amp; nhận báo giá tận xưởng tại ${escHtml(C.company_name)}</h2>\n` +
    `<p>Quý khách cần tư vấn chất liệu giấy, kiểm tra file thiết kế miễn phí hoặc nhận báo giá in nhanh KTS &amp; in Offset số lượng lớn vui lòng liên hệ:</p>\n` +
    `<ul>\n` +
    `  <li><strong>Đơn vị:</strong> ${escHtml(C.company_name)}</li>\n` +
    `  <li><strong>Địa chỉ xưởng:</strong> ${escHtml(C.company_address)}</li>\n` +
    `  <li><strong>Hotline / Zalo báo giá nhanh:</strong> <a href="tel:${escHtml(String(C.company_hotline).replace(/\s+/g, ''))}">${escHtml(C.company_hotline)}</a></li>\n` +
    `  <li><strong>Email nhận file in:</strong> <a href="mailto:${escHtml(C.company_email)}">${escHtml(C.company_email)}</a></li>\n` +
    `  <li><strong>Website:</strong> <a href="${escHtml(C.company_website)}">${escHtml(C.company_website)}</a></li>\n` +
    `</ul>`
  );

  // Meta Excerpt chuẩn SEO (~155 ký tự)
  const plainText = rawContent.replace(/\s+/g, ' ').trim();
  const excerpt = plainText.length > 155 ? plainText.slice(0, 152).trim() + '...' : plainText;
  const slug = toVietnameseSlug(title);

  return {
    title,
    slug,
    excerpt,
    html: htmlParts.join('\n\n')
  };
}

async function testWordPressConnection(override = {}) {
  const base = getWordPressConfig();
  const siteUrl = String(override.site_url || base.site_url || '').trim().replace(/\/+$/, '');
  const username = String(override.username || base.username || '').trim();
  const appPassword = String(override.app_password || base.app_password || '').trim();
  if (!siteUrl || !username || !appPassword) {
    throw new Error('Vui lòng nhập đầy đủ Website URL, Tên đăng nhập WordPress và Application Password.');
  }

  const authHeader = buildAuthHeader(username, appPassword);
  const meRes = await wpFetch(`${siteUrl}/wp-json/wp/v2/users/me`, {
    headers: { Authorization: authHeader, Accept: 'application/json' }
  });
  const meJson = await meRes.json().catch(() => null);
  if (!meRes.ok || !meJson?.id) {
    const rawMsg = meJson?.message || `HTTP ${meRes.status}`;
    const hint = meRes.status === 401
      ? ' (Kiểm tra lại: 1) Dùng đúng Tên người dùng không dấu trong WP → Thành viên → Hồ sơ thay vì Email; 2) Nếu dùng hosting Apache/cPanel, thêm dòng "SetEnvIf Authorization \"(.*)\" HTTP_AUTHORIZATION=$1" vào đầu file .htaccess của WordPress).'
      : '';
    throw new Error(`${rawMsg}${hint}`);
  }

  let categories = [];
  try {
    const catRes = await wpFetch(`${siteUrl}/wp-json/wp/v2/categories?per_page=50`, {
      headers: { Authorization: authHeader, Accept: 'application/json' }
    });
    const catJson = await catRes.json().catch(() => []);
    if (catRes.ok && Array.isArray(catJson)) {
      categories = catJson.map(c => ({ id: c.id, name: c.name, count: c.count || 0 }));
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('wp_categories_cache_json', ?)").run(JSON.stringify(categories));
    }
  } catch (_) {}

  return {
    ok: true,
    site_url: siteUrl,
    user_name: meJson.name || meJson.slug || username,
    categories
  };
}

async function uploadFeaturedImageToWordPress(mediaUrl, title, cfg) {
  if (!mediaUrl) return 0;
  try {
    let buf = null;
    let fileName = `intiachop-${Date.now()}.png`;
    let mime = 'image/png';

    if (/^https?:\/\//i.test(mediaUrl)) {
      const driveId = gdrive.extractDriveFileId(mediaUrl);
      const fetchUrl = driveId ? gdrive.buildDriveLinks(driveId).direct_url : mediaUrl;
      const r = await fetch(fetchUrl);
      if (!r.ok) return 0;
      const ct = String(r.headers.get('content-type') || '');
      if (ct.includes('jpeg') || ct.includes('jpg')) { mime = 'image/jpeg'; fileName = `intiachop-${Date.now()}.jpg`; }
      else if (ct.includes('webp')) { mime = 'image/webp'; fileName = `intiachop-${Date.now()}.webp`; }
      buf = Buffer.from(await r.arrayBuffer());
    } else {
      const localPath = path.join(__dirname, '..', mediaUrl.replace(/^\/+/, ''));
      if (!fs.existsSync(localPath)) return 0;
      buf = fs.readFileSync(localPath);
      fileName = path.basename(localPath);
      if (fileName.endsWith('.jpg') || fileName.endsWith('.jpeg')) mime = 'image/jpeg';
      else if (fileName.endsWith('.webp')) mime = 'image/webp';
    }

    if (!buf || !buf.length) return 0;
    const upRes = await wpFetch(`${cfg.site_url}/wp-json/wp/v2/media`, {
      method: 'POST',
      headers: {
        Authorization: buildAuthHeader(cfg.username, cfg.app_password),
        'Content-Type': mime,
        'Content-Disposition': `attachment; filename="${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}"`
      },
      body: buf
    });
    const upJson = await upRes.json().catch(() => null);
    if (upRes.ok && upJson?.id) {
      // Cập nhật alt_text chuẩn SEO cho ảnh đại diện
      wpFetch(`${cfg.site_url}/wp-json/wp/v2/media/${upJson.id}`, {
        method: 'POST',
        headers: {
          Authorization: buildAuthHeader(cfg.username, cfg.app_password),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ alt_text: title, title })
      }).catch(() => {});
      return upJson.id;
    }
    return 0;
  } catch (_) {
    return 0;
  }
}

async function publishPostToWordPress(post, overrideCategoryId = '') {
  const cfg = getWordPressConfig();
  if (!cfg.site_url || !cfg.username || !cfg.app_password) {
    throw new Error('Chưa cấu hình kết nối WordPress (Website URL, Username, Application Password) trong cài đặt AI Fanpage.');
  }

  const seo = buildSeoHtmlFromFanpagePost(post, cfg);
  let featuredMediaId = 0;
  if (post.media_url) {
    featuredMediaId = await uploadFeaturedImageToWordPress(post.media_url, seo.title, cfg);
  }

  const body = {
    title: seo.title,
    content: seo.html,
    excerpt: seo.excerpt,
    slug: seo.slug,
    status: cfg.default_status || 'publish'
  };
  if (featuredMediaId > 0) body.featured_media = featuredMediaId;
  const rawCat = String(overrideCategoryId || post.wp_category_id || cfg.default_category_id || '').trim();
  const catIds = rawCat.split(/[,\s]+/).map(x => parseInt(x, 10)).filter(n => n > 0);
  if (catIds.length > 0) body.categories = catIds;

  const res = await wpFetch(`${cfg.site_url}/wp-json/wp/v2/posts`, {
    method: 'POST',
    headers: {
      Authorization: buildAuthHeader(cfg.username, cfg.app_password),
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify(body)
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.id) {
    throw new Error(json?.message || `Đăng bài WordPress thất bại (HTTP ${res.status})`);
  }

  return {
    ok: true,
    wp_post_id: String(json.id),
    wp_post_url: json.link || `${cfg.site_url}/?p=${json.id}`,
    featured_media_id: featuredMediaId
  };
}

module.exports = {
  getWordPressConfig,
  saveWordPressConfig,
  buildAuthHeader,
  wpFetch,
  toVietnameseSlug,
  buildSeoHtmlFromFanpagePost,
  testWordPressConnection,
  publishPostToWordPress
};
