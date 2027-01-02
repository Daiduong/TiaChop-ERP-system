// server/seo_ai.js - Đội SEO AI Tự Vận Hành (GĐ1 MVP + GĐ2 Topic Cluster & Automation + GĐ3 Closed-Loop GSC)
const express = require('express');
const crypto = require('crypto');
const { GoogleGenAI } = require('@google/genai');
const { db } = require('./db');
const { calculateOptimalPrice } = require('./pricing');
const { resolveDefaultVatRate } = require('./vat_policies');
const { decryptSecret } = require('./crypto_vault');
const { logAudit } = require('./audit');
const wp = require('./wordpress');
const { assertSafePublicUrlAsync } = require('./middleware');
const aiProvider = require('./ai_provider');

const router = express.Router();

// ==========================================
// 1. AUTO-MIGRATION SCHEMA ĐỘI SEO AI
// ==========================================
db.exec(`
  CREATE TABLE IF NOT EXISTS seo_clusters (
    id TEXT PRIMARY KEY,
    pillar_name TEXT NOT NULL,
    primary_keyword TEXT NOT NULL,
    secondary_keywords TEXT DEFAULT '',
    search_intent TEXT DEFAULT 'COMMERCIAL',
    target_url TEXT DEFAULT '',
    priority TEXT DEFAULT 'MEDIUM',
    status TEXT DEFAULT 'IDEA',
    notes TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS seo_articles (
    id TEXT PRIMARY KEY,
    cluster_id TEXT,
    title TEXT NOT NULL,
    slug TEXT NOT NULL,
    primary_keyword TEXT NOT NULL,
    secondary_keywords TEXT DEFAULT '',
    search_intent TEXT DEFAULT 'COMMERCIAL',
    meta_title TEXT DEFAULT '',
    meta_description TEXT DEFAULT '',
    excerpt TEXT DEFAULT '',
    content_html TEXT DEFAULT '',
    schema_json TEXT DEFAULT '',
    faq_json TEXT DEFAULT '[]',
    internal_links_json TEXT DEFAULT '[]',
    image_alt TEXT DEFAULT '',
    image_prompt TEXT DEFAULT '',
    word_count INTEGER DEFAULT 0,
    seo_score INTEGER DEFAULT 0,
    qa_notes_json TEXT DEFAULT '[]',
    wp_post_id INTEGER,
    wp_post_url TEXT DEFAULT '',
    wp_category_id TEXT DEFAULT '',
    wp_status TEXT DEFAULT 'draft',
    status TEXT DEFAULT 'DRAFT',
    scheduled_at DATETIME,
    published_at DATETIME,
    gsc_impressions INTEGER DEFAULT 0,
    gsc_clicks INTEGER DEFAULT 0,
    gsc_ctr REAL DEFAULT 0,
    gsc_position REAL DEFAULT 0,
    gsc_updated_at DATETIME,
    created_by TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS seo_audits (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL,
    score INTEGER DEFAULT 0,
    ttfb_ms INTEGER DEFAULT 0,
    findings_json TEXT DEFAULT '[]',
    summary_json TEXT DEFAULT '{}',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS seo_gsc_metrics (
    id TEXT PRIMARY KEY,
    page_url TEXT NOT NULL,
    query TEXT DEFAULT '',
    impressions INTEGER DEFAULT 0,
    clicks INTEGER DEFAULT 0,
    ctr REAL DEFAULT 0,
    position REAL DEFAULT 0,
    period_start TEXT DEFAULT '',
    period_end TEXT DEFAULT '',
    synced_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_seo_articles_status ON seo_articles(status);
  CREATE INDEX IF NOT EXISTS idx_seo_articles_slug ON seo_articles(slug);
  CREATE INDEX IF NOT EXISTS idx_seo_gsc_page ON seo_gsc_metrics(page_url);
`);

(function initSeoSettings() {
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  ins.run('seo_auto_enabled', '0');
  ins.run('seo_auto_days', '1,3,5'); // Thứ 2, 4, 6
  ins.run('seo_auto_draft_hour', '17'); // 17h chiều viết nháp gửi Telegram duyệt
  ins.run('seo_auto_publish_hour', '9'); // 9h sáng hôm sau đăng bài đã duyệt
  ins.run('seo_auto_last_run_date', '');
  ins.run('seo_gsc_site_url', 'https://www.intiachop.com/');
  ins.run('seo_wp_posts_cache_json', '[]');
})();

// ==========================================
// 2. HELPERS CHUNG (GEMINI RETRY, TELEGRAM, GUARDRAIL, SSRF)
// ==========================================
function getSeoSettings() {
  const rows = db.prepare(`
    SELECT key, value FROM settings
    WHERE key LIKE 'seo_%' OR key LIKE 'wp_%'
      OR key IN ('gemini_api_key', 'gemini_model', 'telegram_bot_token', 'telegram_chat_id', 'company_name', 'company_hotline', 'company_address', 'company_email', 'company_website', 'gdrive_service_account_json')
  `).all();
  const m = {};
  rows.forEach(r => { m[r.key] = r.value; });
  return {
    auto_enabled: m.seo_auto_enabled === '1',
    auto_days: String(m.seo_auto_days || '1,3,5'),
    auto_draft_hour: parseInt(m.seo_auto_draft_hour, 10) || 17,
    auto_publish_hour: parseInt(m.seo_auto_publish_hour, 10) || 9,
    auto_last_run_date: String(m.seo_auto_last_run_date || ''),
    gsc_site_url: String(m.seo_gsc_site_url || 'https://www.intiachop.com/'),
    wp_site_url: String(m.wp_site_url || 'https://www.intiachop.com').replace(/\/+$/, ''),
    wp_default_category_id: String(m.wp_default_category_id || ''),
    has_gemini_key: !!(decryptSecret(m.gemini_api_key || '') || aiProvider.getOpenRouterConfig().has_openrouter_key),
    gemini_api_key: decryptSecret(m.gemini_api_key || ''),
    gemini_model: String(m.gemini_model || 'gemini-2.5-flash'),
    telegram_bot_token: decryptSecret(m.telegram_bot_token || ''),
    telegram_chat_id: String(m.telegram_chat_id || ''),
    company_name: m.company_name || 'Công ty TNHH TM DV In Tia Chớp',
    company_hotline: m.company_hotline || '0917 667 937',
    company_address: m.company_address || '233B Phan Văn Trị, P.11, Q. Bình Thạnh, TP.HCM',
    company_email: m.company_email || 'in@intiachop.com',
    company_website: m.company_website || 'https://www.intiachop.com',
    gdrive_service_account_json: decryptSecret(m.gdrive_service_account_json || ''),
    wp_posts_cache: (() => { try { return JSON.parse(m.seo_wp_posts_cache_json || '[]'); } catch (_) { return []; } })()
  };
}

function normVn(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .trim();
}

function assertSafePublicUrl(rawUrl) {
  const parsed = new URL(String(rawUrl || '').trim());
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Chỉ hỗ trợ URL HTTP/HTTPS');
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' || host === '0.0.0.0' || host.endsWith('.local') ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new Error('Không được phép quét địa chỉ nội bộ (SSRF protection)');
  }
  return parsed.toString();
}

async function callGeminiWithFallback(prompt) {
  const cfg = getSeoSettings();
  const out = await aiProvider.generateTextWithFallback({
    prompt,
    geminiRunner: async () => {
      const ai = new GoogleGenAI({ apiKey: cfg.gemini_api_key });
      const models = [...new Set([cfg.gemini_model, 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'])];
      let lastErr = null;
      for (const model of models) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const resp = await ai.models.generateContent({ model, contents: prompt });
            const text = String(resp?.text || '').trim();
            if (text) return text;
          } catch (err) {
            lastErr = err;
            const msg = String(err?.message || err || '');
            const transient = /503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|temporarily/i.test(msg);
            if (transient && attempt === 0) {
              await new Promise(r => setTimeout(r, 1000));
              continue;
            }
            if (transient) break;
            throw err;
          }
        }
      }
      throw lastErr || new Error('AI Gemini tạm quá tải (503). Vui lòng thử lại sau ít giây.');
    }
  });
  return out.text;
}

async function notifyTelegramSeo(text) {
  try {
    const cfg = getSeoSettings();
    if (!cfg.telegram_bot_token || !cfg.telegram_chat_id) return;
    await fetch(`https://api.telegram.org/bot${cfg.telegram_bot_token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.telegram_chat_id, text, parse_mode: 'HTML' })
    }).catch(() => {});
  } catch (_) {}
}

function parseJsonBlock(rawText, isArray = false) {
  let txt = String(rawText || '').trim();
  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) txt = fenced[1].trim();
  const openChar = isArray ? '[' : '{';
  const closeChar = isArray ? ']' : '}';
  const start = txt.indexOf(openChar);
  const end = txt.lastIndexOf(closeChar);
  if (start < 0 || end <= start) throw new Error('Phản hồi AI không phải JSON hợp lệ.');
  return JSON.parse(txt.slice(start, end + 1));
}

function stripHtmlTags(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function countWords(html) {
  const txt = stripHtmlTags(html);
  if (!txt) return 0;
  return txt.split(/\s+/).filter(Boolean).length;
}

// ==========================================
// 3. BẢNG GIÁ THAM KHẢO TỪ ERP (TUYỆT ĐỐI CHỈ GIÁ BÁN, KHÔNG LỘ GIÁ VỐN)
// ==========================================
function buildErpPriceReferenceTable(keyword = '') {
  const s = normVn(keyword);
  const fmt = n => new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0)) + ' đ';
  const defaultVatRate = resolveDefaultVatRate().vat_rate;
  let title = defaultVatRate > 0
    ? `Bảng giá in ấn tham khảo tại In Tia Chớp (chưa VAT ${defaultVatRate}%)`
    : 'Bảng giá in ấn tham khảo tại In Tia Chớp (VAT 0%)';
  const rows = [];

  try {
    if (/namecard|danh thiep|card visit/.test(s)) {
      title = 'Bảng giá in Namecard C300 cán mờ 2 mặt (hộp 100 cái)';
      for (const qty of [2, 5, 10, 20]) {
        const r = calculateOptimalPrice(db, { group: 'DIGITAL', card: 'namecard', width: 90, height: 54, quantity: qty, pcsPerUnit: 100, unit: 'hộp', paper: 'C300', printSides: 2, lamination: 'MATTE_2S' });
        rows.push([`Namecard C300 mờ 2 mặt (9×5.4cm)`, `${qty} hộp`, fmt(r.unitPrice) + '/hộp', fmt(r.suggestedSellingPrice)]);
      }
    } else if (/decal|tem|sticker|nhan/.test(s)) {
      const mat = /sua|nhua/.test(s) ? 'DECAL_SUA' : (/trong/.test(s) ? 'DECAL_TRONG' : 'DECAL_GIAY');
      const matName = mat === 'DECAL_SUA' ? 'Decal nhựa sữa (chống nước)' : (mat === 'DECAL_TRONG' ? 'Decal trong suốt' : 'Decal giấy bế demi');
      title = `Bảng giá in ${matName} kích thước 5×5cm`;
      for (const qty of [300, 500, 1000, 2000]) {
        const r = calculateOptimalPrice(db, { group: 'DIGITAL', card: 'sticker', width: 50, height: 50, quantity: qty, paper: mat, printSides: 1, lamination: 'GLOSS_1S', finishing: ['DIE_CUT_DEMI'] });
        rows.push([matName, `${qty.toLocaleString('vi-VN')} con`, fmt(r.unitPrice) + '/con', fmt(r.suggestedSellingPrice)]);
      }
    } else if (/hiflex|bat|standee|pp|quang cao|bang ron|backdrop/.test(s)) {
      title = 'Bảng giá in quảng cáo khổ lớn (Bạt Hiflex / Standee PP)';
      const items = [
        ['Bạt Hiflex 3.2dzem (1×2m)', { group: 'LARGE_FORMAT', material: 'HIFLEX', width: 1000, height: 2000, quantity: 1 }],
        ['Bạt Hiflex đế xám (2×3m)', { group: 'LARGE_FORMAT', material: 'HIFLEX_GRAY', width: 2000, height: 3000, quantity: 1 }],
        ['Standee PP trong nhà (80×180cm + chân)', { group: 'LARGE_FORMAT', material: 'PP', width: 800, height: 1800, quantity: 1, finishing: ['STANDEE'] }],
        ['PP ngoài trời bồi Formex (60×90cm)', { group: 'LARGE_FORMAT', material: 'PP_OUTDOOR', width: 600, height: 900, quantity: 1, finishing: ['MOUNT_FOAM'] }]
      ];
      for (const [label, inp] of items) {
        const r = calculateOptimalPrice(db, inp);
        rows.push([label, '1 tấm/bộ', fmt(r.unitPrice), fmt(r.suggestedSellingPrice)]);
      }
    } else if (/lo xo|tai lieu|dong cuon/.test(s)) {
      title = 'Bảng giá in tài liệu đóng lò xo khổ A4 (ruột F80 2 mặt trắng đen, bìa cứng)';
      for (const qty of [5, 10, 20, 50]) {
        const r = calculateOptimalPrice(db, { group: 'DOCUMENT_SPIRAL', size: 'A4', quantity: qty, ruot: { pages: 60, printMode: '2 mặt Trắng Đen' }, front: { paper: 'Bìa cứng' }, hasGlass: true });
        rows.push(['A4 • 60 trang • Bìa cứng + kính', `${qty} cuốn`, fmt(r.unitPrice) + '/cuốn', fmt(r.suggestedSellingPrice)]);
      }
    } else {
      const isA4 = /\ba4\b/.test(s);
      const card = isA4 ? 'flyer_a4' : 'flyer_a5';
      const w = isA4 ? 210 : 148, h = isA4 ? 297 : 210;
      const lbl = isA4 ? 'Tờ rơi A4 C150 2 mặt' : 'Tờ rơi A5 C150 2 mặt';
      title = `Bảng giá in ${lbl} (cập nhật trực tiếp từ hệ thống)`;
      for (const qty of [500, 1000, 2000, 5000]) {
        const r = calculateOptimalPrice(db, { group: 'DIGITAL', card, width: w, height: h, quantity: qty, paper: 'C150', printSides: 2, lamination: 'NONE' });
        rows.push([lbl, `${qty.toLocaleString('vi-VN')} tờ`, fmt(r.unitPrice) + '/tờ', fmt(r.suggestedSellingPrice)]);
      }
    }
  } catch (err) {
    console.warn('[SEO_AI] buildErpPriceReferenceTable error:', err.message);
    return { title: '', html: '', rows: [] };
  }

  if (!rows.length) return { title: '', html: '', rows: [] };
  const html = `
<table style="width:100%;border-collapse:collapse;margin:18px 0;font-size:15px;">
  <thead>
    <tr style="background:#0284c7;color:#ffffff;">
      <th style="border:1px solid #cbd5e1;padding:10px;text-align:left;">Sản phẩm / Quy cách</th>
      <th style="border:1px solid #cbd5e1;padding:10px;text-align:center;">Số lượng</th>
      <th style="border:1px solid #cbd5e1;padding:10px;text-align:right;">Đơn giá tham khảo</th>
      <th style="border:1px solid #cbd5e1;padding:10px;text-align:right;">Tổng tạm tính</th>
    </tr>
  </thead>
  <tbody>
    ${rows.map((r, i) => `
    <tr style="background:${i % 2 === 0 ? '#ffffff' : '#f8fafc'};">
      <td style="border:1px solid #cbd5e1;padding:9px;">${r[0]}</td>
      <td style="border:1px solid #cbd5e1;padding:9px;text-align:center;">${r[1]}</td>
      <td style="border:1px solid #cbd5e1;padding:9px;text-align:right;">${r[2]}</td>
      <td style="border:1px solid #cbd5e1;padding:9px;text-align:right;"><strong>${r[3]}</strong></td>
    </tr>`).join('')}
  </tbody>
</table>
<p style="font-size:13px;color:#64748b;"><em>* ${defaultVatRate > 0 ? `Giá chưa bao gồm VAT ${defaultVatRate}%` : 'Giá áp dụng mức VAT 0%'} và có thể thay đổi theo định lượng giấy/gia công thực tế. Đặt số lượng càng lớn đơn giá càng ưu đãi.</em></p>`;
  return { title, html, rows };
}

// ==========================================
// 4. CHẤM ĐIỂM ON-PAGE SEO (0-100) + GUARDRAIL CHẶN LỘ GIÁ VỐN
// ==========================================
function scoreSeoArticle(article = {}) {
  let score = 0;
  const notes = [];
  const kw = normVn(article.primary_keyword || '');
  const titleNorm = normVn(article.title || '');
  const metaTitle = String(article.meta_title || article.title || '').trim();
  const metaDesc = String(article.meta_description || '').trim();
  const slug = String(article.slug || '').trim();
  const html = String(article.content_html || '');
  const textNorm = normVn(stripHtmlTags(html));
  const words = countWords(html);

  // Guardrail chặn rò rỉ giá vốn nội bộ
  const leakPatterns = [/gia von/i, /loi nhuan gop/i, /\bmargin\b/i, /\bncc_[a-z0-9]+/i, /ngoc minh/i, /thanh danh/i];
  const leaks = leakPatterns.filter(rx => rx.test(textNorm)).map(rx => rx.source);
  if (leaks.length > 0) {
    notes.push({ level: 'FAIL', msg: 'CẢNH BÁO BẢO MẬT: Phát hiện từ khóa nội bộ / giá vốn xưởng trong bài viết!' });
    score -= 30;
  } else {
    score += 10;
    notes.push({ level: 'PASS', msg: 'Không rò rỉ giá vốn hay thông tin xưởng nội bộ.' });
  }

  // Độ dài bài viết (20 điểm)
  if (words >= 1000) { score += 20; notes.push({ level: 'PASS', msg: `Độ dài chuẩn SEO (${words} từ).` }); }
  else if (words >= 600) { score += 12; notes.push({ level: 'WARN', msg: `Bài hơi ngắn (${words} từ — nên ≥ 1.000 từ).` }); }
  else { score += 4; notes.push({ level: 'FAIL', msg: `Nội dung quá mỏng (${words} từ — dễ bị đánh giá thin content).` }); }

  // Từ khóa chính trong Title & Slug (20 điểm)
  if (kw && titleNorm.includes(kw)) { score += 12; notes.push({ level: 'PASS', msg: 'Từ khóa chính có trong tiêu đề.' }); }
  else notes.push({ level: 'WARN', msg: 'Chưa thấy từ khóa chính nguyên văn trong tiêu đề.' });

  const kwSlug = wp.toVietnameseSlug(article.primary_keyword || '');
  if (kwSlug && slug.includes(kwSlug.slice(0, 12))) { score += 8; notes.push({ level: 'PASS', msg: 'URL Slug chứa từ khóa chính.' }); }
  else notes.push({ level: 'WARN', msg: 'Nên tối ưu URL Slug chứa từ khóa chính.' });

  // Meta Title & Meta Description (15 điểm)
  if (metaTitle.length >= 30 && metaTitle.length <= 65) { score += 7; notes.push({ level: 'PASS', msg: `Meta Title chuẩn (${metaTitle.length} ký tự).` }); }
  else notes.push({ level: 'WARN', msg: `Meta Title (${metaTitle.length} ký tự — lý tưởng 35–60).` });

  if (metaDesc.length >= 100 && metaDesc.length <= 165) { score += 8; notes.push({ level: 'PASS', msg: `Meta Description chuẩn (${metaDesc.length} ký tự).` }); }
  else notes.push({ level: 'WARN', msg: `Meta Description (${metaDesc.length} ký tự — lý tưởng 120–155).` });

  // Cấu trúc H2/H3 & Bảng giá (15 điểm)
  const h2Count = (html.match(/<h2[\s>]/gi) || []).length;
  if (h2Count >= 3) { score += 10; notes.push({ level: 'PASS', msg: `Cấu trúc tốt (${h2Count} thẻ H2).` }); }
  else notes.push({ level: 'WARN', msg: `Cần thêm thẻ H2 chia mục (hiện có ${h2Count}).` });

  if (/<table[\s>]/i.test(html)) { score += 5; notes.push({ level: 'PASS', msg: 'Có bảng giá / so sánh HTML (tối ưu Featured Snippet).' }); }

  // FAQ & JSON-LD Schema (10 điểm)
  let hasFaq = false;
  try { hasFaq = Array.isArray(JSON.parse(article.faq_json || '[]')) && JSON.parse(article.faq_json || '[]').length >= 2; } catch (_) {}
  if (hasFaq || /faq|câu hỏi thường gặp/i.test(html)) { score += 5; notes.push({ level: 'PASS', msg: 'Có mục FAQ giải đáp khách hàng.' }); }
  if (String(article.schema_json || '').includes('@context')) { score += 5; notes.push({ level: 'PASS', msg: 'Đã gắn JSON-LD Schema.' }); }

  // Internal link (10 điểm)
  if (/<a\s+[^>]*href=["'][^"']*intiachop\.com|href=["']\/portal/i.test(html)) {
    score += 10; notes.push({ level: 'PASS', msg: 'Đã có liên kết nội bộ / CTA đặt in.' });
  } else {
    notes.push({ level: 'WARN', msg: 'Nên thêm ít nhất 1 liên kết nội bộ về dịch vụ / cổng đặt in.' });
  }

  return { score: Math.max(0, Math.min(100, Math.round(score))), word_count: words, notes };
}

// ==========================================
// 5. GĐ 1: SEO SITE AUDITOR (QUÉT TRỰC TIẾP WEBSITE)
// ==========================================
async function runSiteAudit(rawUrl) {
  const cfg = getSeoSettings();
  const targetUrl = await assertSafePublicUrlAsync(rawUrl || cfg.wp_site_url || 'https://www.intiachop.com');
  const start = Date.now();
  const res = await fetch(targetUrl, {
    redirect: 'follow',
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; TiaChopSEOAuditor/1.0)' }
  });
  const ttfbMs = Date.now() - start;
  const html = await res.text();

  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim();
  const metaDesc = (html.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i)?.[1] ||
                    html.match(/<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i)?.[1] || '').trim();
  const canonical = (html.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']*)["']/i)?.[1] || '').trim();
  const h1Count = (html.match(/<h1[\s>]/gi) || []).length;
  const h2Count = (html.match(/<h2[\s>]/gi) || []).length;
  const imgs = html.match(/<img\b[^>]*>/gi) || [];
  const imgsMissingAlt = imgs.filter(tag => !/\balt\s*=\s*["'][^"']+["']/i.test(tag)).length;
  const hasOg = /<meta[^>]+property=["']og:title["']/i.test(html);
  const hasSchema = /application\/ld\+json/i.test(html);
  const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
  const words = countWords(html);
  const isHttps = String(res.url || targetUrl).startsWith('https://');

  const findings = [];
  let score = 100;

  if (!isHttps) { score -= 20; findings.push({ priority: 'P0', area: 'Bảo mật', issue: 'Website chưa dùng HTTPS chuẩn.', fix: 'Bật chứng chỉ SSL (Let’s Encrypt) và redirect 301 HTTP → HTTPS.' }); }
  if (ttfbMs > 1500) { score -= 12; findings.push({ priority: 'P1', area: 'Tốc độ', issue: `Phản hồi máy chủ chậm (${ttfbMs} ms).`, fix: 'Bật cache trang WordPress (LiteSpeed Cache / WP Rocket) và tối ưu ảnh WebP.' }); }
  else if (ttfbMs > 800) { score -= 5; findings.push({ priority: 'P2', area: 'Tốc độ', issue: `TTFB hơi cao (${ttfbMs} ms).`, fix: 'Kiểm tra cache trang và nén Gzip/Brotli.' }); }

  if (!title) { score -= 15; findings.push({ priority: 'P0', area: 'On-Page', issue: 'Thiếu thẻ <title>.', fix: 'Thêm tiêu đề chứa từ khóa chính (40–60 ký tự) qua Rank Math / Yoast SEO.' }); }
  else if (title.length < 25 || title.length > 68) { score -= 6; findings.push({ priority: 'P2', area: 'On-Page', issue: `Độ dài <title> chưa tối ưu (${title.length} ký tự).`, fix: 'Chỉnh trong khoảng 35–60 ký tự để hiển thị đẹp trên Google.' }); }

  if (!metaDesc) { score -= 12; findings.push({ priority: 'P0', area: 'On-Page', issue: 'Thiếu thẻ Meta Description.', fix: 'Viết mô tả hấp dẫn 120–155 ký tự có từ khóa chính + hotline.' }); }
  else if (metaDesc.length < 70 || metaDesc.length > 170) { score -= 4; findings.push({ priority: 'P2', area: 'On-Page', issue: `Meta Description (${metaDesc.length} ký tự).`, fix: 'Điều chỉnh về khoảng 120–155 ký tự.' }); }

  if (h1Count === 0) { score -= 10; findings.push({ priority: 'P1', area: 'Cấu trúc', issue: 'Trang thiếu thẻ <h1>.', fix: 'Mỗi trang nên có đúng 1 thẻ H1 chứa từ khóa mục tiêu.' }); }
  else if (h1Count > 1) { score -= 5; findings.push({ priority: 'P2', area: 'Cấu trúc', issue: `Có ${h1Count} thẻ <h1> (nên chỉ có 1).`, fix: 'Chuyển các tiêu đề phụ sang H2/H3.' }); }

  if (!canonical) { score -= 8; findings.push({ priority: 'P1', area: 'Kỹ thuật', issue: 'Thiếu thẻ Canonical.', fix: 'Bật Canonical tự động trong Rank Math / Yoast SEO để tránh trùng lặp nội dung.' }); }
  if (!hasSchema) { score -= 8; findings.push({ priority: 'P1', area: 'Schema', issue: 'Chưa phát hiện dữ liệu có cấu trúc JSON-LD Schema.', fix: 'Thêm LocalBusiness / FAQPage Schema (Đội SEO AI đã tự sinh sẵn trong mỗi bài!).' }); }
  if (!hasOg) { score -= 4; findings.push({ priority: 'P2', area: 'Social', issue: 'Thiếu thẻ Open Graph (og:title).', fix: 'Bật Open Graph để chia sẻ link lên Facebook/Zalo hiện đẹp.' }); }
  if (!hasViewport) { score -= 10; findings.push({ priority: 'P0', area: 'Mobile', issue: 'Thiếu meta viewport cho di động.', fix: 'Thêm <meta name="viewport" content="width=device-width, initial-scale=1">.' }); }
  if (imgsMissingAlt > 0) { score -= Math.min(10, imgsMissingAlt * 2); findings.push({ priority: 'P1', area: 'Hình ảnh', issue: `Có ${imgsMissingAlt}/${imgs.length} ảnh thiếu thuộc tính alt.`, fix: 'Bổ sung alt mô tả sản phẩm in ấn chứa từ khóa.' }); }
  if (words < 300) { score -= 8; findings.push({ priority: 'P1', area: 'Nội dung', issue: `Nội dung trang hơi mỏng (~${words} từ).`, fix: 'Bổ sung mô tả dịch vụ, bảng giá tham khảo và câu hỏi thường gặp (FAQ).' }); }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const summary = {
    final_url: res.url || targetUrl,
    http_status: res.status,
    is_https: isHttps,
    title,
    title_len: title.length,
    meta_desc_len: metaDesc.length,
    h1_count: h1Count,
    h2_count: h2Count,
    imgs_total: imgs.length,
    imgs_missing_alt: imgsMissingAlt,
    has_canonical: !!canonical,
    has_schema: hasSchema,
    has_og: hasOg,
    word_count: words
  };

  const id = `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(`
    INSERT INTO seo_audits (id, url, score, ttfb_ms, findings_json, summary_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(id, targetUrl, score, ttfbMs, JSON.stringify(findings), JSON.stringify(summary));

  return { id, url: targetUrl, score, ttfb_ms: ttfbMs, findings, summary };
}

// ==========================================
// 5B. TỰ ĐỘNG SỬA LỖI SEO TRÊN WORDPRESS (REST API + SNIPPET)
// ==========================================
function buildSmartAltText(mediaItem, companyName = 'In Tia Chớp') {
  const rawTitle = stripHtmlTags(mediaItem?.title?.rendered || '');
  const slugBase = String(mediaItem?.slug || '').replace(/-\d+x\d+$/, '').replace(/[-_]+/g, ' ').trim();
  const cleanTitle = rawTitle
    .replace(/\.(jpg|jpeg|png|webp|gif|svg)$/i, '')
    .replace(/-\d+x\d+$/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Tránh alt vô nghĩa kiểu "IMG 1234" hoặc "image 2"
  let base = (cleanTitle && !/^(img|image|dsc|photo|screenshot|untitled|anh|hinh)[\s\d]*$/i.test(cleanTitle))
    ? cleanTitle
    : (slugBase && !/^(img|image|dsc|photo|screenshot|untitled|anh|hinh)[\s\d]*$/i.test(slugBase) ? slugBase : 'Sản phẩm in ấn nhanh chất lượng cao');

  if (base.length > 90) base = base.slice(0, 90).trim();
  const low = normVn(base);
  const compShort = String(companyName || 'In Tia Chớp').replace(/^công ty tnhh tm dv\s*/i, '').trim() || 'In Tia Chớp';
  return low.includes('tia chop') ? base : `${base} - ${compShort}`;
}

function buildWpThemeFixSnippet(cfg = {}) {
  const company = String(cfg.company_name || 'In Tia Chớp').replace(/^công ty tnhh tm dv\s*/i, '').trim();
  const hotline = String(cfg.company_hotline || '0917 667 937').trim();
  const metaDesc = `${company} chuyên in nhanh kỹ thuật số, in offset tờ rơi, namecard, decal, tem nhãn, standee giá xưởng tại TP.HCM. Tư vấn báo giá nhanh: ${hotline}.`
    .replace(/"/g, '&quot;');
  const h1Text = `${company} — Dịch Vụ In Nhanh & In Offset Giá Xưởng TP.HCM`;
  const defaultAlt = `${company} - Dịch vụ in nhanh và in offset giá xưởng TP.HCM`.replace(/"/g, '&quot;');

  return `<?php
/**
 * Plugin Name: TiaChop SEO Auto-Fix
 * Description: Tự động vá Meta Description, thẻ H1 & alt ảnh còn thiếu ngay trên HTML đầu ra (tạo bởi ERP Tia Chớp).
 * Cách cài: Lưu vào wp-content/mu-plugins/tiachop-seo-autofix.php HOẶC dán cuối file functions.php của theme (bỏ dòng <?php).
 * Lưu ý: Sau khi lưu, hãy XÓA CACHE WordPress (LiteSpeed Cache / WP Rocket) rồi bấm "Quét lại website".
 */
add_action('template_redirect', function () {
    if (is_admin() || wp_doing_ajax() || (defined('REST_REQUEST') && REST_REQUEST)) return;
    ob_start(function ($html) {
        if (!is_string($html) || stripos($html, '</head>') === false) return $html;

        // 1. Chỉ chèn Meta Description nếu HTML thực tế chưa có (kể cả khi đã cài Yoast / Rank Math)
        if ((is_front_page() || is_home()) && !preg_match('/<meta[^>]+name=["\\\']description["\\\']/i', $html)) {
            $tag = '<meta name="description" content="${metaDesc}" />' . "\\n";
            $html = preg_replace('/<\\/head>/i', $tag . '</head>', $html, 1);
        }

        // 2. Chỉ chèn H1 chuẩn trợ năng nếu trang chủ thực tế chưa có thẻ <h1>
        if ((is_front_page() || is_home()) && !preg_match('/<h1[\\s>]/i', $html)) {
            $h1 = '<h1 style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;">${h1Text}</h1>';
            $html = preg_replace('/<body[^>]*>/i', '$0' . $h1, $html, 1);
        }

        // 3. Tự động điền thuộc tính alt cho các thẻ <img> bị thiếu alt hoặc alt=""
        $html = preg_replace_callback('/<img\\b[^>]*>/i', function ($m) {
            $img = $m[0];
            if (preg_match('/\\balt\\s*=\\s*["\\\'][^"\\\']+["\\\']/i', $img)) return $img;
            $alt = '${defaultAlt}';
            if (preg_match('/\\bsrc\\s*=\\s*["\\\']([^"\\\']+)["\\\']/i', $img, $sm)) {
                $name = pathinfo(parse_url($sm[1], PHP_URL_PATH) ?: '', PATHINFO_FILENAME);
                $name = trim(preg_replace('/[-_]+|\\d+x\\d+/', ' ', (string)$name));
                if (strlen($name) >= 3 && !preg_match('/^(img|image|dsc|photo|untitled)\\s*\\d*$/i', $name)) {
                    $alt = esc_attr($name . ' - ${company}');
                }
            }
            if (preg_match('/\\balt\\s*=\\s*["\\\']["\\\']/i', $img)) {
                return preg_replace('/\\balt\\s*=\\s*["\\\']["\\\']/i', 'alt="' . $alt . '"', $img, 1);
            }
            return preg_replace('/<img\\b/i', '<img alt="' . $alt . '"', $img, 1);
        }, $html);

        return $html;
    });
}, 0);`;
}

async function runConcurrentPool(items, concurrency, workerFn) {
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      await workerFn(current);
    }
  });
  await Promise.allSettled(workers);
}

async function autoFixWordPressIssues(opts = {}) {
  const wpCfg = wp.getWordPressConfig();
  const seoCfg = getSeoSettings();
  if (!wpCfg.username || !wpCfg.app_password) {
    throw new Error('Chưa cấu hình tài khoản WordPress (Username + Application Password) trong Admin / AI Fanpage → WordPress.');
  }
  const authHeaders = {
    Authorization: wp.buildAuthHeader(wpCfg.username, wpCfg.app_password),
    'Content-Type': 'application/json'
  };
  const maxMedia = Math.max(1, Math.min(100, parseInt(opts.max_media, 10) || 60));

  const report = {
    media_scanned: 0,
    media_fixed: 0,
    media_failed: 0,
    media_samples: [],
    posts_checked: 0,
    posts_excerpt_fixed: 0,
    tagline_updated: false,
    manual_items: [],
    snippet_php: buildWpThemeFixSnippet(seoCfg),
    warnings: []
  };

  // 1. Tự động điền alt_text cho ảnh Media Library còn thiếu (quét nhiều trang đến khi tìm đủ ảnh thiếu alt)
  try {
    const missing = [];
    for (let page = 1; page <= 5; page++) {
      const mediaRes = await wp.wpFetch(`${wpCfg.site_url}/wp-json/wp/v2/media?media_type=image&per_page=100&page=${page}&_fields=id,slug,title,alt_text,source_url`, {
        headers: { Authorization: authHeaders.Authorization }
      });
      if (!mediaRes.ok) {
        if (page === 1) report.warnings.push(`Không đọc được thư viện Media WP (HTTP ${mediaRes.status}).`);
        break;
      }
      const items = await mediaRes.json();
      if (!Array.isArray(items) || !items.length) break;
      report.media_scanned += items.length;
      for (const m of items) {
        if (!String(m.alt_text || '').trim() && missing.length < maxMedia) missing.push(m);
      }
      if (items.length < 100 || missing.length >= maxMedia) break;
    }

    await runConcurrentPool(missing, 6, async (item) => {
      const altText = buildSmartAltText(item, seoCfg.company_name);
      try {
        const upRes = await wp.wpFetch(`${wpCfg.site_url}/wp-json/wp/v2/media/${item.id}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ alt_text: altText })
        });
        if (upRes.ok) {
          report.media_fixed++;
          if (report.media_samples.length < 6) {
            report.media_samples.push({ id: item.id, alt_text: altText, url: item.source_url || '' });
          }
        } else {
          report.media_failed++;
        }
      } catch (_) {
        report.media_failed++;
      }
    });
  } catch (err) {
    report.warnings.push(`Lỗi sửa alt ảnh: ${err.message}`);
  }

  // 2. Tự động bổ sung excerpt (mô tả ngắn SEO) cho các bài viết mới nhất còn trống
  try {
    const postRes = await wp.wpFetch(`${wpCfg.site_url}/wp-json/wp/v2/posts?per_page=15&_fields=id,title,excerpt,content,slug`, {
      headers: { Authorization: authHeaders.Authorization }
    });
    if (postRes.ok) {
      const posts = await postRes.json();
      report.posts_checked = Array.isArray(posts) ? posts.length : 0;
      const postsNeedExcerpt = (Array.isArray(posts) ? posts : []).filter(p => stripHtmlTags(p.excerpt?.rendered || '').length < 40);
      await runConcurrentPool(postsNeedExcerpt, 5, async (p) => {
        const bodyTxt = stripHtmlTags(p.content?.rendered || '');
        const newExcerpt = (bodyTxt ? bodyTxt.slice(0, 148).trim() : `${stripHtmlTags(p.title?.rendered || '')} - Báo giá in nhanh ${seoCfg.company_hotline}`) + '...';
        const upPost = await wp.wpFetch(`${wpCfg.site_url}/wp-json/wp/v2/posts/${p.id}`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ excerpt: newExcerpt })
        }).catch(() => null);
        if (upPost && upPost.ok) report.posts_excerpt_fixed++;
      });
    }
  } catch (err) {
    report.warnings.push(`Lỗi bổ sung mô tả bài viết: ${err.message}`);
  }

  // 3. Kiểm tra & bổ sung Tagline (description) WordPress nếu đang để trống
  try {
    const setRes = await wp.wpFetch(`${wpCfg.site_url}/wp-json/wp/v2/settings`, {
      headers: { Authorization: authHeaders.Authorization }
    });
    if (setRes.ok) {
      const st = await setRes.json();
      if (!String(st.description || '').trim()) {
        const newDesc = `In nhanh kỹ thuật số & in offset giá xưởng TP.HCM — Hotline ${seoCfg.company_hotline}`;
        const upSet = await wp.wpFetch(`${wpCfg.site_url}/wp-json/wp/v2/settings`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ description: newDesc })
        }).catch(() => null);
        if (upSet && upSet.ok) report.tagline_updated = true;
      }
    }
  } catch (_) {}

  // 4. Liệt kê các mục cần snippet / plugin vì WordPress REST API không cho sửa PHP theme & server cache
  const latestAudit = db.prepare('SELECT * FROM seo_audits ORDER BY created_at DESC LIMIT 1').get();
  let findings = [];
  try { findings = JSON.parse(latestAudit?.findings_json || '[]'); } catch (_) {}
  for (const f of findings) {
    const txt = `${f.area || ''} ${f.issue || ''}`.toLowerCase();
    if (/meta description/.test(txt)) {
      report.manual_items.push({
        area: 'Meta Description trang chủ',
        status: 'SNIPPET',
        action: 'Copy đoạn code PHP bên dưới vào wp-content/mu-plugins/tiachop-seo-autofix.php (hoặc functions.php) — hoặc điền ô Meta Description trang chủ trong Rank Math / Yoast SEO.'
      });
    } else if (/<h1>/.test(txt)) {
      report.manual_items.push({
        area: 'Thẻ <h1> trang chủ',
        status: 'SNIPPET',
        action: 'Đoạn code PHP bên dưới tự thêm <h1> chuẩn SEO/trợ năng cho trang chủ (không làm vỡ bố cục giao diện).'
      });
    } else if (/tốc độ|ttfb|chậm/.test(txt)) {
      report.manual_items.push({
        area: 'Tốc độ máy chủ (TTFB)',
        status: 'SERVER',
        action: 'Cài & bật LiteSpeed Cache (hoặc WP Rocket), bật Page Cache + nén WebP. REST API không thể bật cache hosting trực tiếp.'
      });
    }
  }

  return report;
}

// ==========================================
// 6. GĐ 1 & 2: ĐỀ XUẤT CỤM TỪ KHÓA TỪ DỮ LIỆU ERP + CSKH
// ==========================================
async function suggestKeywordsFromERP() {
  const topItems = db.prepare(`
    SELECT item_name, COUNT(*) AS cnt
    FROM order_items
    WHERE item_name IS NOT NULL AND TRIM(item_name) != ''
    GROUP BY LOWER(TRIM(item_name))
    ORDER BY cnt DESC
    LIMIT 12
  `).all();

  const recentMsgs = db.prepare(`
    SELECT message_text FROM chat_messages
    WHERE sender_type = 'CUSTOMER' AND message_text IS NOT NULL AND LENGTH(message_text) > 10
    ORDER BY created_at DESC
    LIMIT 20
  `).all().map(r => r.message_text.slice(0, 120));

  const fallbackClusters = [
    { pillar_name: 'In Tờ Rơi', primary_keyword: 'in tờ rơi A5 giá rẻ TPHCM', secondary_keywords: 'in tờ rơi nhanh Bình Thạnh, bảng giá in tờ rơi A5 C150, in tờ rơi số lượng ít', search_intent: 'COMMERCIAL', priority: 'HIGH' },
    { pillar_name: 'In Namecard', primary_keyword: 'in namecard lấy liền Bình Thạnh', secondary_keywords: 'in danh thiếp C300 cán mờ, bảng giá in namecard TPHCM, thiết kế namecard đẹp', search_intent: 'LOCAL', priority: 'HIGH' },
    { pillar_name: 'In Tem Decal', primary_keyword: 'in tem nhãn decal nhựa sữa chống nước', secondary_keywords: 'in sticker bế demi TPHCM, bảng giá in tem decal giấy, in tem vỡ bảo hành', search_intent: 'COMMERCIAL', priority: 'HIGH' },
    { pillar_name: 'In Quảng Cáo Khổ Lớn', primary_keyword: 'in standee PP giá rẻ TPHCM', secondary_keywords: 'in bạt hiflex Bình Thạnh, in PP bồi formex, in backdrop sự kiện lấy gấp', search_intent: 'COMMERCIAL', priority: 'MEDIUM' },
    { pillar_name: 'In Tài Liệu Đóng Cuốn', primary_keyword: 'in tài liệu đóng lò xo A4 TPHCM', secondary_keywords: 'in màu tài liệu hội thảo, đóng gáy lò xo bìa cứng mica, photocopy giá sỉ', search_intent: 'LOCAL', priority: 'MEDIUM' }
  ];

  try {
    const prompt = `Bạn là Trưởng phòng SEO ngành in ấn tại TP.HCM (In Tia Chớp - Bình Thạnh, website intiachop.com).
Dựa trên dữ liệu thực tế từ hệ thống ERP & chat khách hàng dưới đây, hãy đề xuất 8 cụm từ khóa SEO có tỷ lệ chuyển đổi ra đơn cao nhất.

Sản phẩm khách đặt nhiều nhất trong ERP:
${topItems.map(i => `- ${i.item_name} (${i.cnt} lượt)`).join('\n') || '- Tờ rơi, Namecard, Tem Decal, Tài liệu lò xo, Standee'}

Câu hỏi gần đây của khách trên CSKH:
${recentMsgs.slice(0, 10).map(m => `- ${m}`).join('\n') || '- Khách hay hỏi báo giá theo số lượng, in gấp lấy liền trong ngày, giao hàng Bình Thạnh/TP.HCM'}

Trả về DUY NHẤT 1 JSON array (không bọc markdown), mỗi phần tử:
{
  "pillar_name": "Tên nhóm trụ cột ngắn gọn",
  "primary_keyword": "Từ khóa chính (tiếng Việt có dấu, rõ intent)",
  "secondary_keywords": "3-4 từ khóa phụ ngăn cách dấu phẩy",
  "search_intent": "COMMERCIAL" | "LOCAL" | "INFORMATIONAL" | "PRICING",
  "priority": "HIGH" | "MEDIUM"
}`;
    const raw = await callGeminiWithFallback(prompt);
    const parsed = parseJsonBlock(raw, true);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return { source: 'AI_ERP', top_items: topItems, suggestions: parsed.slice(0, 10) };
    }
  } catch (_) {}

  return { source: 'ERP_FALLBACK', top_items: topItems, suggestions: fallbackClusters };
}

function checkKeywordCannibalization(keyword, excludeId = '') {
  const kwNorm = normVn(keyword);
  if (!kwNorm) return [];
  const arts = db.prepare('SELECT id, title, primary_keyword, status, wp_post_url FROM seo_articles').all();
  return arts.filter(a => a.id !== excludeId && (normVn(a.primary_keyword) === kwNorm || normVn(a.title).includes(kwNorm)));
}

// ==========================================
// 7. GĐ 2: ĐỒNG BỘ BÀI VIẾT WORDPRESS & TỰ CHÈN INTERNAL LINK
// ==========================================
async function syncWordPressPostsCache() {
  const cfg = wp.getWordPressConfig();
  if (!cfg.site_url) throw new Error('Chưa cấu hình URL website WordPress');
  const headers = { 'User-Agent': 'TiaChopERP-SEO/1.0' };
  if (cfg.username && cfg.app_password) {
    headers.Authorization = wp.buildAuthHeader(cfg.username, cfg.app_password);
  }
  const url = `${cfg.site_url}/wp-json/wp/v2/posts?per_page=50&_fields=id,slug,title,link,status`;
  const res = await wp.wpFetch(url, { headers });
  if (!res.ok) throw new Error(`Không lấy được danh sách bài WordPress (HTTP ${res.status})`);
  const list = await res.json();
  const simplified = (Array.isArray(list) ? list : []).map(p => ({
    id: p.id,
    slug: p.slug,
    title: stripHtmlTags(p.title?.rendered || ''),
    link: p.link
  })).filter(p => p.link && p.title);
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('seo_wp_posts_cache_json', ?)").run(JSON.stringify(simplified));
  return simplified;
}

function buildInternalLinksSection(currentSlug = '', keyword = '') {
  const cfg = getSeoSettings();
  const kwNorm = normVn(keyword);
  const candidates = [];

  // Ưu tiên bài đã có trên WordPress + bài SEO đã đăng trong ERP
  const localPublished = db.prepare("SELECT title, slug, wp_post_url FROM seo_articles WHERE wp_post_url != '' AND slug != ? ORDER BY published_at DESC LIMIT 20").all(currentSlug);
  localPublished.forEach(p => candidates.push({ title: p.title, link: p.wp_post_url, slug: p.slug }));
  (cfg.wp_posts_cache || []).forEach(p => {
    if (p.slug !== currentSlug && !candidates.some(c => c.link === p.link)) {
      candidates.push({ title: p.title, link: p.link, slug: p.slug });
    }
  });

  // Lọc các bài liên quan nhất
  const scored = candidates.map(c => {
    const tNorm = normVn(c.title);
    const words = kwNorm.split(/\s+/).filter(w => w.length >= 3);
    const overlap = words.filter(w => tNorm.includes(w)).length;
    return { ...c, overlap };
  }).sort((a, b) => b.overlap - a.overlap).slice(0, 3);

  const portalLink = `${cfg.wp_site_url}/`;
  const links = scored.length ? scored : [{ title: `Dịch vụ in ấn nhanh & báo giá tại ${cfg.company_name}`, link: portalLink }];
  const html = `
<div style="background:#f0f9ff;border-left:4px solid #0284c7;padding:14px 16px;margin:20px 0;border-radius:6px;">
  <strong>Xem thêm dịch vụ liên quan:</strong>
  <ul style="margin:8px 0 0 18px;padding:0;">
    ${links.map(l => `<li><a href="${l.link}" style="color:#0284c7;font-weight:600;">${l.title}</a></li>`).join('')}
  </ul>
</div>`;
  return { links, html };
}

// ==========================================
// 8. GĐ 1: SINH BÀI VIẾT CHUẨN SEO (DÀI + BẢNG GIÁ ERP + FAQ + SCHEMA)
// ==========================================
async function generateSeoArticle(opts = {}) {
  const cfg = getSeoSettings();
  const primaryKw = String(opts.primary_keyword || '').trim();
  if (!primaryKw) throw new Error('Vui lòng nhập từ khóa chính (primary_keyword).');
  const secondaryKw = String(opts.secondary_keywords || '').trim();
  const intent = String(opts.search_intent || 'COMMERCIAL').toUpperCase();
  const includePrice = opts.include_price_table !== false;
  const priceTable = includePrice ? buildErpPriceReferenceTable(primaryKw) : { title: '', html: '', rows: [] };
  const slug = wp.toVietnameseSlug(opts.slug || primaryKw);
  const internalBlock = buildInternalLinksSection(slug, primaryKw);

  let generated = null;
  let aiWarning = '';
  try {
    const prompt = `Bạn là Chuyên gia SEO Copywriter ngành in ấn tại Việt Nam viết cho ${cfg.company_name} (${cfg.company_website}, địa chỉ: ${cfg.company_address}, hotline: ${cfg.company_hotline}).

Hãy viết 1 bài blog CHUẨN SEO chuyên sâu (KHÔNG viết ngắn kiểu Facebook) cho:
- Từ khóa chính: "${primaryKw}"
- Từ khóa phụ: "${secondaryKw || 'báo giá in nhanh, in lấy liền Bình Thạnh, in ấn TPHCM'}"
- Ý định tìm kiếm: ${intent}

YÊU CẦU NGHIÊM NGẶT:
- TUYỆT ĐỐI KHÔNG nhắc đến "giá vốn", "lợi nhuận gộp", "margin", tên xưởng gia công nội bộ.
- Trả về DUY NHẤT 1 JSON object hợp lệ (không bọc markdown):
{
  "title": "Tiêu đề H1 hấp dẫn chứa từ khóa chính (45-65 ký tự)",
  "meta_title": "Meta title chuẩn SEO (40-60 ký tự)",
  "meta_description": "Meta description có từ khóa chính + CTA hotline (120-155 ký tự)",
  "excerpt": "Tóm tắt ngắn 2 câu",
  "image_alt": "Alt text mô tả ảnh sản phẩm chứa từ khóa chính",
  "image_prompt": "Prompt tiếng Anh chi tiết để tạo ảnh studio minh họa sản phẩm in ấn",
  "content_html": "Nội dung HTML dài 1.100–1.500 từ gồm: Sapo mở bài, 4-5 thẻ <h2> có nội dung thực tế hữu ích (ưu điểm, chọn chất liệu giấy/định lượng, quy trình đặt in & giao hàng, lưu ý file thiết kế CMYK/tràn lề). KHÔNG chèn <html>/<body>/<table> vì hệ thống sẽ tự chèn bảng giá thật.",
  "faq": [
    { "q": "Câu hỏi thường gặp 1?", "a": "Câu trả lời chi tiết 2-3 câu." },
    { "q": "Câu hỏi thường gặp 2?", "a": "Câu trả lời chi tiết 2-3 câu." },
    { "q": "Câu hỏi thường gặp 3?", "a": "Câu trả lời chi tiết 2-3 câu." }
  ]
}`;
    const raw = await callGeminiWithFallback(prompt);
    generated = parseJsonBlock(raw, false);
  } catch (err) {
    aiWarning = err.message;
    generated = {
      title: `${primaryKw.charAt(0).toUpperCase() + primaryKw.slice(1)} — Báo Giá Mới Nhất 2026`,
      meta_title: `${primaryKw} | Báo Giá & In Nhanh — In Tia Chớp`.slice(0, 60),
      meta_description: `Dịch vụ ${primaryKw} chất lượng sắc nét, lấy nhanh tại ${cfg.company_address}. Xem bảng giá mới nhất & gọi ngay ${cfg.company_hotline}.`.slice(0, 155),
      excerpt: `Tổng hợp quy cách, bảng giá tham khảo mới nhất và lưu ý kỹ thuật khi đặt ${primaryKw} tại In Tia Chớp.`,
      image_alt: `${primaryKw} sắc nét tại In Tia Chớp TP.HCM`,
      image_prompt: `Professional commercial print shop studio photography showing crisp finished printed products for ${primaryKw}, clean lighting, modern desk mockup`,
      content_html: `
<p>Nếu bạn đang tìm dịch vụ <strong>${primaryKw}</strong> chất lượng cao, màu sắc trung thực và giao hàng đúng hẹn tại TP.HCM, bài viết này sẽ giúp bạn nắm rõ quy cách chuẩn, bảng giá tham khảo và những mẹo đặt in tiết kiệm chi phí nhất.</p>
<h2>1. Tại sao nên chọn in ấn chuyên nghiệp tại In Tia Chớp?</h2>
<p>Với hệ thống máy in nhanh kỹ thuật số và công nghệ in offset hiện đại, In Tia Chớp đáp ứng linh hoạt từ đơn hàng số lượng ít lấy liền trong ngày đến đơn số lượng lớn tối ưu chi phí cho doanh nghiệp, cửa hàng và agency thiết kế.</p>
<h2>2. Hướng dẫn chọn chất liệu &amp; gia công phù hợp</h2>
<p>Tùy theo mục đích sử dụng, bạn nên lựa chọn định lượng giấy (Couche, Fort, Ivory) hoặc chất liệu decal (decal giấy, decal nhựa sữa chống nước, decal trong) kết hợp cán màng bóng/mờ, bế demi hoặc bo góc để tăng độ bền và tính thẩm mỹ.</p>
<h2>3. Lưu ý chuẩn bị file thiết kế trước khi in</h2>
<p>Để ấn phẩm thành phẩm sắc nét như thiết kế, file in nên xuất định dạng PDF chất lượng cao, hệ màu CMYK, độ phân giải tối thiểu 300 DPI và chừa tràn lề (bleed) mỗi cạnh 2mm. Bạn chỉ cần gửi link Google Drive bật quyền xem, đội ngũ kỹ thuật sẽ kiểm tra miễn phí trước khi in.</p>
<h2>4. Quy trình đặt in nhanh &amp; giao hàng</h2>
<p>Liên hệ hotline <strong>${cfg.company_hotline}</strong> hoặc đặt trực tiếp tại xưởng <strong>${cfg.company_address}</strong> để nhận báo giá trong 5 phút và hỗ trợ giao hàng tận nơi khu vực TP.HCM.</p>`,
      faq: [
        { q: `Đặt ${primaryKw} bao lâu có hàng?`, a: `Đơn in nhanh KTS có thể lấy trong ngày hoặc 24 giờ. Đơn số lượng lớn in offset thường hoàn thiện từ 3–5 ngày làm việc.` },
        { q: `Chưa có file thiết kế có đặt in được không?`, a: `Có. Đội ngũ thiết kế của In Tia Chớp hỗ trợ dàn trang và kiểm tra file chuẩn in trước khi sản xuất.` },
        { q: `Có xuất hóa đơn VAT không?`, a: `Có. Công ty TNHH TM DV In Tia Chớp hỗ trợ xuất hóa đơn VAT đầy đủ theo yêu cầu doanh nghiệp.` }
      ]
    };
  }

  const faqList = Array.isArray(generated.faq) ? generated.faq.filter(f => f && f.q && f.a) : [];
  const faqHtml = faqList.length ? `
<h2>Câu hỏi thường gặp về ${primaryKw}</h2>
${faqList.map(f => `<h3>${f.q}</h3><p>${f.a}</p>`).join('\n')}` : '';

  const ctaHtml = `
<div style="background:linear-gradient(135deg,#0284c7,#0369a1);color:#ffffff;padding:18px 20px;border-radius:10px;margin:24px 0;">
  <h3 style="margin:0 0 6px;color:#ffffff;">Cần báo giá nhanh ${primaryKw}?</h3>
  <p style="margin:0 0 8px;">Liên hệ ngay <strong>${cfg.company_name}</strong> — Hotline/Zalo: <strong>${cfg.company_hotline}</strong></p>
  <p style="margin:0;font-size:13.5px;">Địa chỉ: ${cfg.company_address} • Website: <a href="${cfg.company_website}" style="color:#fde68a;font-weight:700;">${cfg.company_website}</a></p>
</div>`;

  const priceBlockHtml = priceTable.html ? `\n<h2>${priceTable.title}</h2>\n${priceTable.html}` : '';
  const fullHtml = `${generated.content_html || ''}\n${priceBlockHtml}\n${internalBlock.html}\n${faqHtml}\n${ctaHtml}`.trim();

  const schemaObj = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'LocalBusiness',
        name: cfg.company_name,
        telephone: cfg.company_hotline,
        address: { '@type': 'PostalAddress', streetAddress: cfg.company_address, addressLocality: 'TP. Hồ Chí Minh', addressCountry: 'VN' },
        url: cfg.company_website
      },
      ...(faqList.length ? [{
        '@type': 'FAQPage',
        mainEntity: faqList.map(f => ({
          '@type': 'Question',
          name: f.q,
          acceptedAnswer: { '@type': 'Answer', text: f.a }
        }))
      }] : [])
    ]
  };
  const schemaJson = JSON.stringify(schemaObj, null, 2);

  const id = `seo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const finalSlug = wp.toVietnameseSlug(generated.title || primaryKw);
  const draftRecord = {
    title: generated.title || primaryKw,
    slug: finalSlug,
    primary_keyword: primaryKw,
    meta_title: generated.meta_title || generated.title || primaryKw,
    meta_description: generated.meta_description || '',
    content_html: fullHtml,
    schema_json: schemaJson,
    faq_json: JSON.stringify(faqList)
  };
  const qa = scoreSeoArticle(draftRecord);

  db.prepare(`
    INSERT INTO seo_articles (
      id, cluster_id, title, slug, primary_keyword, secondary_keywords, search_intent,
      meta_title, meta_description, excerpt, content_html, schema_json, faq_json,
      internal_links_json, image_alt, image_prompt, word_count, seo_score, qa_notes_json,
      wp_category_id, status, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?)
  `).run(
    id, opts.cluster_id || null, draftRecord.title, finalSlug, primaryKw, secondaryKw, intent,
    draftRecord.meta_title, draftRecord.meta_description, String(generated.excerpt || ''),
    fullHtml, schemaJson, draftRecord.faq_json,
    JSON.stringify(internalBlock.links), String(generated.image_alt || ''), String(generated.image_prompt || ''),
    qa.word_count, qa.score, JSON.stringify(qa.notes),
    String(opts.wp_category_id || cfg.wp_default_category_id || ''),
    String(opts.created_by || 'Đội SEO AI')
  );

  if (opts.cluster_id) {
    db.prepare("UPDATE seo_clusters SET status = 'DRAFTED', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(opts.cluster_id);
  }

  return { article: db.prepare('SELECT * FROM seo_articles WHERE id = ?').get(id), qa, warning: aiWarning || null };
}

// ==========================================
// 9. ĐĂNG BÀI LÊN WORDPRESS (TÁI SỬ DỤNG server/wordpress.js)
// ==========================================
async function publishArticleToWordPress(articleId, opts = {}) {
  const art = db.prepare('SELECT * FROM seo_articles WHERE id = ?').get(articleId);
  if (!art) throw new Error('Không tìm thấy bài viết SEO.');
  const cfg = wp.getWordPressConfig();
  if (!cfg.username || !cfg.app_password) {
    throw new Error('Chưa cấu hình tài khoản WordPress (Username + Application Password) trong Admin / AI Fanpage → WordPress.');
  }

  const targetStatus = (opts.status === 'publish' || opts.status === 'draft') ? opts.status : cfg.default_status;
  const catId = String(opts.category_id || art.wp_category_id || cfg.wp_default_category_id || '').trim();
  const schemaScript = art.schema_json ? `\n<script type="application/ld+json">\n${art.schema_json}\n</script>` : '';

  const payload = {
    title: art.title,
    slug: art.slug || wp.toVietnameseSlug(art.title),
    content: `${art.content_html || ''}${schemaScript}`,
    excerpt: art.meta_description || art.excerpt || '',
    status: targetStatus
  };
  if (catId && /^\d+$/.test(catId)) payload.categories = [parseInt(catId, 10)];

  const isUpdate = !!art.wp_post_id;
  const endpoint = isUpdate
    ? `${cfg.site_url}/wp-json/wp/v2/posts/${art.wp_post_id}`
    : `${cfg.site_url}/wp-json/wp/v2/posts`;

  const res = await wp.wpFetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: wp.buildAuthHeader(cfg.username, cfg.app_password)
    },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `WordPress trả về lỗi HTTP ${res.status}`);

  const wpPostUrl = data.link || `${cfg.site_url}/?p=${data.id}`;
  db.prepare(`
    UPDATE seo_articles
    SET wp_post_id = ?, wp_post_url = ?, wp_category_id = ?, wp_status = ?,
        status = 'PUBLISHED', published_at = COALESCE(published_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(data.id, wpPostUrl, catId, targetStatus, art.id);

  if (art.cluster_id) {
    db.prepare("UPDATE seo_clusters SET status = 'PUBLISHED', target_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(wpPostUrl, art.cluster_id);
  }

  return { success: true, wp_post_id: data.id, wp_post_url: wpPostUrl, wp_status: targetStatus };
}

// ==========================================
// 10. GĐ 3: GOOGLE SEARCH CONSOLE (CLOSED-LOOP OPTIMIZATION)
// ==========================================
function getOptimizationOpportunities() {
  const rows = db.prepare(`
    SELECT page_url, query, impressions, clicks, ctr, position, period_start, period_end
    FROM seo_gsc_metrics
    WHERE impressions >= 30
    ORDER BY impressions DESC
    LIMIT 200
  `).all();

  const quickWins = rows.filter(r => r.position >= 4.5 && r.position <= 20.5);
  const lowCtr = rows.filter(r => r.impressions >= 100 && r.ctr < 0.025);
  return { total_rows: rows.length, quick_wins: quickWins.slice(0, 20), low_ctr: lowCtr.slice(0, 20) };
}

// ==========================================
// 11. GĐ 2: SCHEDULER TỰ ĐỘNG (CHIỀU VIẾT NHÁP + BÁO TELEGRAM, SÁNG ĐĂNG)
// ==========================================
let seoSchedulerTimer = null;
function startSeoAiScheduler() {
  if (seoSchedulerTimer) return;
  seoSchedulerTimer = setInterval(async () => {
    try {
      const cfg = getSeoSettings();
      if (!cfg.auto_enabled) return;
      const now = new Date(Date.now() + 7 * 3600 * 1000); // GMT+7
      const dayOfWeek = String(now.getUTCDay()); // 0=CN, 1=T2...
      const hour = now.getUTCHours();
      const todayStr = now.toISOString().slice(0, 10);
      const allowedDays = cfg.auto_days.split(',').map(s => s.trim());

      // Buổi chiều: tự viết bài mới từ cụm từ khóa IDEA ưu tiên cao -> gửi Telegram duyệt
      if (allowedDays.includes(dayOfWeek) && hour === cfg.auto_draft_hour && cfg.auto_last_run_date !== todayStr) {
        const nextCluster = db.prepare("SELECT * FROM seo_clusters WHERE status = 'IDEA' ORDER BY CASE priority WHEN 'HIGH' THEN 1 ELSE 2 END, created_at ASC LIMIT 1").get();
        if (nextCluster) {
          const { article, qa } = await generateSeoArticle({
            cluster_id: nextCluster.id,
            primary_keyword: nextCluster.primary_keyword,
            secondary_keywords: nextCluster.secondary_keywords,
            search_intent: nextCluster.search_intent,
            created_by: 'SEO AI Autopilot'
          });
          db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('seo_auto_last_run_date', ?)").run(todayStr);
          await notifyTelegramSeo(
            `🌐 <b>ĐỘI SEO AI ĐÃ VIẾT XONG BÀI MỚI CHỜ DUYỆT</b>\n` +
            `• Tiêu đề: <b>${article.title}</b>\n` +
            `• Từ khóa: ${article.primary_keyword}\n` +
            `• Điểm SEO On-Page: <b>${qa.score}/100</b> (${qa.word_count} từ)\n` +
            `👉 Vào ERP → <b>🌐 Đội SEO AI</b> để xem và duyệt đăng lên intiachop.com!`
          );
        }
      }

      // Buổi sáng: tự đăng các bài đã bấm Duyệt (APPROVED)
      if (hour === cfg.auto_publish_hour) {
        const approved = db.prepare("SELECT id, title FROM seo_articles WHERE status = 'APPROVED' LIMIT 2").all();
        for (const a of approved) {
          try {
            const pub = await publishArticleToWordPress(a.id, { status: 'publish' });
            await notifyTelegramSeo(`✅ <b>Đội SEO AI đã tự đăng bài:</b> ${a.title}\n🔗 ${pub.wp_post_url}`);
          } catch (e) {
            console.warn('[SEO Scheduler Publish]', e.message);
          }
        }
      }
    } catch (err) {
      console.warn('[SEO Scheduler]', err.message);
    }
  }, 5 * 60 * 1000);
  if (seoSchedulerTimer.unref) seoSchedulerTimer.unref();
}

// ==========================================
// 12. API ROUTES (/api/seo-ai/*)
// ==========================================
router.get('/overview', (req, res) => {
  try {
    const cfg = getSeoSettings();
    const wpCfg = wp.getWordPressConfig();
    const articles = db.prepare('SELECT id, cluster_id, title, slug, primary_keyword, meta_title, meta_description, word_count, seo_score, qa_notes_json, wp_post_id, wp_post_url, wp_category_id, wp_status, status, gsc_impressions, gsc_clicks, gsc_ctr, gsc_position, created_at, published_at FROM seo_articles ORDER BY created_at DESC LIMIT 100').all();
    const clusters = db.prepare('SELECT * FROM seo_clusters ORDER BY CASE priority WHEN \'HIGH\' THEN 1 ELSE 2 END, created_at DESC LIMIT 100').all();
    const audits = db.prepare('SELECT * FROM seo_audits ORDER BY created_at DESC LIMIT 10').all();
    const opportunities = getOptimizationOpportunities();

    res.json({
      config: {
        auto_enabled: cfg.auto_enabled,
        auto_days: cfg.auto_days,
        auto_draft_hour: cfg.auto_draft_hour,
        auto_publish_hour: cfg.auto_publish_hour,
        gsc_site_url: cfg.gsc_site_url,
        wp_site_url: wpCfg.site_url,
        wp_default_category_id: wpCfg.default_category_id,
        wp_categories: wpCfg.categories || [],
        wp_connected: !!(wpCfg.username && wpCfg.app_password),
        has_gemini_key: cfg.has_gemini_key,
        wp_cached_posts_count: (cfg.wp_posts_cache || []).length,
        wp_posts_cache: cfg.wp_posts_cache || []
      },
      stats: {
        total_articles: articles.length,
        pending_approval: articles.filter(a => a.status === 'PENDING_APPROVAL').length,
        published: articles.filter(a => a.status === 'PUBLISHED').length,
        avg_score: articles.length ? Math.round(articles.reduce((s, a) => s + (Number(a.seo_score) || 0), 0) / articles.length) : 0,
        total_clusters: clusters.length,
        latest_audit_score: audits[0]?.score ?? null
      },
      articles,
      clusters,
      audits,
      opportunities
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/config', (req, res) => {
  try {
    const b = req.body || {};
    const up = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    if (b.auto_enabled !== undefined) up.run('seo_auto_enabled', b.auto_enabled ? '1' : '0');
    if (b.auto_days !== undefined) up.run('seo_auto_days', String(b.auto_days));
    if (b.auto_draft_hour !== undefined) up.run('seo_auto_draft_hour', String(Math.min(23, Math.max(0, parseInt(b.auto_draft_hour, 10) || 17))));
    if (b.auto_publish_hour !== undefined) up.run('seo_auto_publish_hour', String(Math.min(23, Math.max(0, parseInt(b.auto_publish_hour, 10) || 9))));
    if (b.gsc_site_url !== undefined) up.run('seo_gsc_site_url', String(b.gsc_site_url || '').trim());
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GĐ 1: Site Auditor
router.post('/audit', async (req, res) => {
  try {
    const result = await runSiteAudit(req.body?.url);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Tự động sửa lỗi SEO trên WordPress (alt ảnh, excerpt, tagline + tạo snippet vá Meta/H1)
router.post('/audit/auto-fix', async (req, res) => {
  try {
    const report = await autoFixWordPressIssues(req.body || {});
    logAudit(req, {
      action: 'SEO_AUTO_FIX_WP',
      entity_type: 'SEO_AUDIT',
      entity_id: 'wordpress',
      summary: `Tự động sửa SEO WP: +${report.media_fixed} alt ảnh, +${report.posts_excerpt_fixed} mô tả bài`
    });
    res.json({ success: true, ...report });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// GĐ 1 & 2: Keyword Researcher & Topic Clusters
router.post('/keywords/suggest', async (req, res) => {
  try {
    res.json(await suggestKeywordsFromERP());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/clusters', (req, res) => {
  try {
    const b = req.body || {};
    const primary_keyword = String(b.primary_keyword || '').trim();
    const pillar_name = String(b.pillar_name || primaryKwFallback(primary_keyword)).trim();
    if (!primary_keyword) return res.status(400).json({ error: 'Vui lòng nhập từ khóa chính' });
    const conflicts = checkKeywordCannibalization(primary_keyword);
    const id = `cls_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    db.prepare(`
      INSERT INTO seo_clusters (id, pillar_name, primary_keyword, secondary_keywords, search_intent, priority, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, pillar_name, primary_keyword, String(b.secondary_keywords || ''), String(b.search_intent || 'COMMERCIAL'), String(b.priority || 'MEDIUM'), String(b.notes || ''));
    res.status(201).json({ success: true, cluster: db.prepare('SELECT * FROM seo_clusters WHERE id = ?').get(id), cannibalization_warnings: conflicts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
function primaryKwFallback(kw) { return String(kw || '').split(/\s+/).slice(0, 3).join(' ') || 'Chủ đề SEO'; }

router.delete('/clusters/:id', (req, res) => {
  db.prepare('DELETE FROM seo_clusters WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// GĐ 2: Sync WP Posts Cache for Internal Linking
router.post('/wp/sync-posts', async (req, res) => {
  try {
    const posts = await syncWordPressPostsCache();
    res.json({ success: true, count: posts.length, posts });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// GĐ 1: Articles CRUD + Generate + Publish WordPress
router.get('/articles/:id', (req, res) => {
  const art = db.prepare('SELECT * FROM seo_articles WHERE id = ?').get(req.params.id);
  if (!art) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
  res.json(art);
});

router.post('/articles/generate', async (req, res) => {
  try {
    const conflicts = checkKeywordCannibalization(req.body?.primary_keyword || '');
    const out = await generateSeoArticle({ ...req.body, created_by: req.user?.full_name || req.user?.username || 'Admin' });
    logAudit(req, { action: 'SEO_ARTICLE_GENERATED', entity_type: 'SEO_ARTICLE', entity_id: out.article.id, summary: `Tạo bài SEO "${out.article.title}" (${out.qa.score}/100 điểm)` });
    res.status(201).json({ ...out, cannibalization_warnings: conflicts });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/articles/:id', (req, res) => {
  try {
    const art = db.prepare('SELECT * FROM seo_articles WHERE id = ?').get(req.params.id);
    if (!art) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    const b = req.body || {};
    const merged = {
      title: b.title !== undefined ? String(b.title).trim() : art.title,
      slug: b.slug !== undefined ? wp.toVietnameseSlug(b.slug) : art.slug,
      primary_keyword: b.primary_keyword !== undefined ? String(b.primary_keyword).trim() : art.primary_keyword,
      meta_title: b.meta_title !== undefined ? String(b.meta_title).trim() : art.meta_title,
      meta_description: b.meta_description !== undefined ? String(b.meta_description).trim() : art.meta_description,
      content_html: b.content_html !== undefined ? String(b.content_html) : art.content_html,
      wp_category_id: b.wp_category_id !== undefined ? String(b.wp_category_id) : art.wp_category_id,
      status: b.status !== undefined ? String(b.status) : art.status,
      schema_json: art.schema_json,
      faq_json: art.faq_json
    };
    const qa = scoreSeoArticle(merged);
    db.prepare(`
      UPDATE seo_articles
      SET title=?, slug=?, primary_keyword=?, meta_title=?, meta_description=?,
          content_html=?, wp_category_id=?, status=?, word_count=?, seo_score=?, qa_notes_json=?, updated_at=CURRENT_TIMESTAMP
      WHERE id=?
    `).run(merged.title, merged.slug, merged.primary_keyword, merged.meta_title, merged.meta_description, merged.content_html, merged.wp_category_id, merged.status, qa.word_count, qa.score, JSON.stringify(qa.notes), art.id);
    res.json({ success: true, article: db.prepare('SELECT * FROM seo_articles WHERE id = ?').get(art.id), qa });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/articles/:id/approve', (req, res) => {
  const r = db.prepare("UPDATE seo_articles SET status='APPROVED', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(req.params.id);
  if (r.changes === 0) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
  res.json({ success: true });
});

router.post('/articles/:id/publish-wp', async (req, res) => {
  try {
    const out = await publishArticleToWordPress(req.params.id, req.body || {});
    logAudit(req, { action: 'SEO_ARTICLE_PUBLISHED_WP', entity_type: 'SEO_ARTICLE', entity_id: req.params.id, summary: `Đăng bài SEO lên WordPress (${out.wp_status}): ${out.wp_post_url}` });
    res.json(out);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/articles/:id', (req, res) => {
  db.prepare('DELETE FROM seo_articles WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// GĐ 3: Optimize CTR (Title & Meta Rewrite)
router.post('/articles/:id/optimize-ctr', async (req, res) => {
  try {
    const art = db.prepare('SELECT * FROM seo_articles WHERE id = ?').get(req.params.id);
    if (!art) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    const prompt = `Viết lại tiêu đề và Meta Description có tỷ lệ click (CTR) cao hơn trên Google cho bài SEO ngành in ấn sau:
- Từ khóa chính: "${art.primary_keyword}"
- Tiêu đề hiện tại: "${art.title}"
- Meta Description hiện tại: "${art.meta_description}"
Trả về DUY NHẤT JSON: { "suggestions": [ { "meta_title": "40-60 ký tự có con số/lợi ích", "meta_description": "120-155 ký tự có CTA hotline", "reason": "lý do ngắn gọn" } ] } (3 gợi ý).`;
    const raw = await callGeminiWithFallback(prompt);
    const data = parseJsonBlock(raw, false);
    res.json({ success: true, suggestions: data.suggestions || [] });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// GĐ 3: Import / Sync Google Search Console CSV hoặc JSON
router.post('/gsc/import', (req, res) => {
  try {
    const { csv_text, rows: rawRows, period_start = '', period_end = '' } = req.body || {};
    let parsed = [];
    if (Array.isArray(rawRows)) {
      parsed = rawRows;
    } else if (csv_text) {
      const lines = String(csv_text).replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
      for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(',').map(c => c.replace(/^"|"$/g, '').trim());
        if (cols.length < 4) continue;
        parsed.push({
          query: cols[0],
          page_url: cols[1].startsWith('http') ? cols[1] : '',
          clicks: Number(cols[2]) || 0,
          impressions: Number(cols[3]) || 0,
          ctr: parseFloat(String(cols[4] || '0').replace('%', '')) / (String(cols[4] || '').includes('%') ? 100 : 1) || 0,
          position: parseFloat(cols[5]) || 0
        });
      }
    }
    if (!parsed.length) return res.status(400).json({ error: 'Không có dòng dữ liệu Search Console hợp lệ.' });

    const ins = db.prepare(`
      INSERT INTO seo_gsc_metrics (id, page_url, query, impressions, clicks, ctr, position, period_start, period_end)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    db.transaction(() => {
      parsed.forEach((r, idx) => {
        const imp = Math.max(0, Math.round(Number(r.impressions) || 0));
        const clk = Math.max(0, Math.round(Number(r.clicks) || 0));
        const ctr = r.ctr !== undefined ? Number(r.ctr) : (imp > 0 ? clk / imp : 0);
        ins.run(`gsc_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`, String(r.page_url || ''), String(r.query || ''), imp, clk, ctr, Number(r.position) || 0, period_start, period_end);
        if (r.page_url) {
          db.prepare(`
            UPDATE seo_articles
            SET gsc_impressions = ?, gsc_clicks = ?, gsc_ctr = ?, gsc_position = ?, gsc_updated_at = CURRENT_TIMESTAMP
            WHERE wp_post_url = ?
          `).run(imp, clk, ctr, Number(r.position) || 0, r.page_url);
        }
      });
    })();

    res.json({ success: true, imported_count: parsed.length, opportunities: getOptimizationOpportunities() });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = {
  router,
  startSeoAiScheduler,
  buildErpPriceReferenceTable,
  scoreSeoArticle,
  checkKeywordCannibalization,
  getOptimizationOpportunities
};
