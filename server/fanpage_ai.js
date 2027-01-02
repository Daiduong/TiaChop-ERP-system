// server/fanpage_ai.js - Đội Ngũ Nhân Viên AI Tự Vận Hành & Chăm Sóc Fanpage Facebook
// 4 Nhân viên AI:
// 1. AI Analyst: Phân tích nhu cầu thật từ Đơn hàng ERP & Tin nhắn CSKH (Zalo/FB)
// 2. AI Copywriter: Viết bài bán hàng chuẩn ngành in + prompt ảnh/video
// 3. AI Designer & Video Producer: Tạo ảnh (gemini-nano-banana-2.1) & video (gemini-omni-1.2-flash)
// 4. AI Publisher: Tự động đăng bài đã duyệt đúng giờ vàng lên Facebook Fanpage Graph API
const express = require('express');
const fs = require('fs');
const path = require('path');
const { GoogleGenAI } = require('@google/genai');
const { db } = require('./db');
const { decryptSecret } = require('./crypto_vault');
const { getAIConfig } = require('./ai_assistant');
const harness = require('./ai_harness');
const gdrive = require('./gdrive');
const wordpress = require('./wordpress');
const { assertSafePublicUrlAsync } = require('./middleware');
const { requireRole } = require('./auth');
const aiProvider = require('./ai_provider');
const telegramBot = require('./telegram_bot');

const router = express.Router();
const MEDIA_DIR = path.join(__dirname, '..', 'uploads', 'fanpage');
if (!fs.existsSync(MEDIA_DIR)) fs.mkdirSync(MEDIA_DIR, { recursive: true });

// ==========================================
// 1. KHỞI TẠO BẢNG & CẤU HÌNH MẶC ĐỊNH
// ==========================================
db.exec(`
  CREATE TABLE IF NOT EXISTS fanpage_ai_posts (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    topic TEXT DEFAULT '',
    content TEXT NOT NULL,
    hashtags TEXT DEFAULT '',
    media_type TEXT DEFAULT 'IMAGE', -- IMAGE | VIDEO | NONE
    image_prompt TEXT DEFAULT '',
    video_prompt TEXT DEFAULT '',
    media_url TEXT DEFAULT '',
    video_url TEXT DEFAULT '',
    video_status TEXT DEFAULT '', -- '' | GENERATING | READY | FAILED
    video_interaction_id TEXT DEFAULT '',
    status TEXT DEFAULT 'PENDING_APPROVAL', -- PENDING_APPROVAL | APPROVED | PUBLISHED | REJECTED | FAILED
    scheduled_at TEXT DEFAULT '',
    published_at DATETIME,
    fb_post_id TEXT DEFAULT '',
    fb_error TEXT DEFAULT '',
    ai_demand_insight TEXT DEFAULT '',
    created_by TEXT DEFAULT 'AI Autopilot',
    approved_by TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS fanpage_ai_logs (
    id TEXT PRIMARY KEY,
    agent_role TEXT NOT NULL, -- ANALYST | COPYWRITER | DESIGNER | VIDEO_PRODUCER | PUBLISHER | AUTOPILOT
    action TEXT NOT NULL,
    detail TEXT DEFAULT '',
    status TEXT DEFAULT 'OK', -- OK | ERROR
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS fanpage_comment_replies (
    comment_id TEXT PRIMARY KEY,
    fb_post_id TEXT NOT NULL,
    commenter_name TEXT DEFAULT '',
    comment_text TEXT DEFAULT '',
    reply_text TEXT DEFAULT '',
    reply_id TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_fp_posts_status_sched ON fanpage_ai_posts(status, scheduled_at);
  CREATE INDEX IF NOT EXISTS idx_fp_logs_created ON fanpage_ai_logs(created_at DESC);
`);

// Migration cột cho Guardrail, Self-Learning, Durable Workflow & Tăng tương tác (Pillar + First Comment)
[
  'ALTER TABLE fanpage_ai_posts ADD COLUMN guardrail_score INTEGER DEFAULT 0',
  "ALTER TABLE fanpage_ai_posts ADD COLUMN guardrail_issues TEXT DEFAULT ''",
  'ALTER TABLE fanpage_ai_posts ADD COLUMN revision_count INTEGER DEFAULT 0',
  "ALTER TABLE fanpage_ai_posts ADD COLUMN ai_original_content TEXT DEFAULT ''",
  "ALTER TABLE fanpage_ai_posts ADD COLUMN workflow_run_id TEXT DEFAULT ''",
  "ALTER TABLE fanpage_ai_posts ADD COLUMN content_pillar TEXT DEFAULT 'TIPS'",
  "ALTER TABLE fanpage_ai_posts ADD COLUMN first_comment TEXT DEFAULT ''",
  "ALTER TABLE fanpage_ai_posts ADD COLUMN fb_first_comment_id TEXT DEFAULT ''",
  "ALTER TABLE fanpage_ai_posts ADD COLUMN target_channel_ids TEXT DEFAULT '[]'",
  "ALTER TABLE fanpage_ai_posts ADD COLUMN fb_post_ids_json TEXT DEFAULT '{}'",
  'ALTER TABLE fanpage_ai_posts ADD COLUMN fb_likes INTEGER DEFAULT 0',
  'ALTER TABLE fanpage_ai_posts ADD COLUMN fb_comments INTEGER DEFAULT 0',
  'ALTER TABLE fanpage_ai_posts ADD COLUMN fb_shares INTEGER DEFAULT 0',
  'ALTER TABLE fanpage_ai_posts ADD COLUMN fb_reach INTEGER DEFAULT 0',
  'ALTER TABLE fanpage_ai_posts ADD COLUMN engagement_score REAL DEFAULT 0',
  'ALTER TABLE fanpage_ai_posts ADD COLUMN metrics_synced_at DATETIME',
  "ALTER TABLE fanpage_ai_posts ADD COLUMN media_suggestion TEXT DEFAULT ''",
  "ALTER TABLE fanpage_ai_posts ADD COLUMN wp_post_id TEXT DEFAULT ''",
  "ALTER TABLE fanpage_ai_posts ADD COLUMN wp_post_url TEXT DEFAULT ''",
  "ALTER TABLE fanpage_ai_posts ADD COLUMN wp_category_id TEXT DEFAULT ''"
].forEach(sql => { try { db.exec(sql); } catch (_) {} });

(function initFanpageSettings() {
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  ins.run('fanpage_ai_autopilot_enabled', '0');
  ins.run('fanpage_ai_daily_hour', '16:00');
  ins.run('fanpage_ai_publish_hour', '09:00');
  // Chuyển lịch mặc định cũ (08:00 / 10:30) sang lịch mới: chiều 16:00 viết bài -> tối duyệt -> 09:00 sáng hôm sau đăng
  db.prepare("UPDATE settings SET value = '16:00' WHERE key = 'fanpage_ai_daily_hour' AND value = '08:00'").run();
  db.prepare("UPDATE settings SET value = '09:00' WHERE key = 'fanpage_ai_publish_hour' AND value = '10:30'").run();
  ins.run('fanpage_ai_posts_per_day', '1');
  ins.run('fanpage_ai_auto_image', '1');
  ins.run('fanpage_ai_auto_first_comment', '1');
  ins.run('fanpage_ai_auto_reply_comments', '1');
  ins.run('fanpage_ai_brand_voice', 'Chuyên nghiệp, thân thiện, thực chiến ngành in ấn thương mại TP.HCM — nhấn mạnh: giá tận xưởng, in nhanh lấy liền, kiểm tra file in miễn phí, giao hàng tận nơi.');
  ins.run('fanpage_ai_contact_footer',
    '────────────────────\n' +
    '⚡ CÔNG TY TNHH TM DV IN TIA CHỚP\n' +
    '📞 Hotline / Zalo báo giá nhanh: 0917 667 937\n' +
    '🌐 Website: https://tiachop.com\n' +
    '📍 Địa chỉ: TP. Hồ Chí Minh'
  );
  ins.run('fanpage_ai_last_run_date', '');
  ins.run('fanpage_ai_last_analysis_json', '');
})();

function logAgent(role, action, detail = '', status = 'OK') {
  try {
    db.prepare(`
      INSERT INTO fanpage_ai_logs (id, agent_role, action, detail, status)
      VALUES (?, ?, ?, ?, ?)
    `).run(`fpl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, role, action, String(detail || '').slice(0, 600), status);
  } catch (_) {}
}

function getFanpageSettings() {
  const rows = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'fanpage_ai_%' OR key IN ('company_name', 'company_hotline', 'company_website', 'telegram_bot_token', 'telegram_chat_id')").all();
  const cfg = {};
  rows.forEach(r => { cfg[r.key] = r.key === 'telegram_bot_token' ? decryptSecret(r.value) : r.value; });
  return cfg;
}

function decryptFbChannel(ch) {
  if (!ch) return ch;
  return { ...ch, access_token: decryptSecret(ch.access_token), app_secret: decryptSecret(ch.app_secret) };
}

function getAllFacebookChannels() {
  return db.prepare(`
    SELECT * FROM chat_channels
    WHERE platform = 'FACEBOOK' AND status = 'ACTIVE'
      AND page_id IS NOT NULL AND TRIM(page_id) != ''
      AND access_token IS NOT NULL AND TRIM(access_token) != ''
    ORDER BY (id = 'channel_fb_main') DESC, created_at ASC
  `).all().map(decryptFbChannel);
}

function getFacebookChannel(channelId = '') {
  if (channelId) {
    const exact = db.prepare("SELECT * FROM chat_channels WHERE id = ? AND platform = 'FACEBOOK'").get(String(channelId));
    if (exact) return decryptFbChannel(exact);
  }
  const all = getAllFacebookChannels();
  return all[0] || decryptFbChannel(db.prepare("SELECT * FROM chat_channels WHERE platform = 'FACEBOOK' ORDER BY updated_at DESC LIMIT 1").get() || null);
}

function parseJsonSafe(str, fallback) {
  try { return JSON.parse(str || ''); } catch (_) { return fallback; }
}

function resolveTargetChannelsForPost(post) {
  const all = getAllFacebookChannels();
  if (!all.length) return [];
  const ids = parseJsonSafe(post?.target_channel_ids, []);
  if (Array.isArray(ids) && ids.length > 0) {
    const matched = all.filter(c => ids.includes(c.id));
    if (matched.length > 0) return matched;
  }
  return all;
}

function getVnNow() {
  return new Date(Date.now() + 7 * 3600000);
}

// Tính lịch tự đăng thông minh: nếu giờ viết bài chiều (VD: 16:00) đã qua giờ đăng buổi sáng (VD: 09:00) -> tự hẹn sang sáng NGÀY HÔM SAU!
function computeNextPublishSlot(publishHour = '09:00') {
  const slotHM = /^\d{2}:\d{2}$/.test(String(publishHour || '')) ? String(publishHour) : '09:00';
  const vnNow = getVnNow();
  const nowHM = vnNow.toISOString().slice(11, 16);
  const targetDate = nowHM >= slotHM
    ? new Date(vnNow.getTime() + 86400000).toISOString().slice(0, 10)
    : vnNow.toISOString().slice(0, 10);
  return `${targetDate}T${slotHM}`;
}

async function notifyFanpageTelegram(text, extraBody = {}) {
  try {
    const cfg = getFanpageSettings();
    if (!cfg.telegram_bot_token || !cfg.telegram_chat_id) return null;
    const r = await fetch(`https://api.telegram.org/bot${cfg.telegram_bot_token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: cfg.telegram_chat_id, text, parse_mode: 'HTML', ...extraBody })
    });
    return await r.json().catch(() => null);
  } catch (_) {
    return null;
  }
}

function getGeminiClient(apiVersion = null) {
  const aiCfg = getAIConfig();
  if (!aiCfg.gemini_api_key) {
    throw new Error('Chưa cấu hình Google AI Studio API Key trong Quản Trị Hệ Thống → Trợ Lý AI Gemini.');
  }
  const opts = { apiKey: aiCfg.gemini_api_key };
  if (apiVersion) opts.apiVersion = apiVersion;
  return { ai: new GoogleGenAI(opts), model: aiCfg.gemini_model || 'gemini-4-hydrogen' };
}

// ==========================================
// 2. NHÂN VIÊN AI #1: PHÂN TÍCH NHU CẦU THỊ TRƯỜNG TỪ DỮ LIỆU ERP THẬT
// ==========================================
function gatherRealBusinessDemandData() {
  const topProducts = db.prepare(`
    SELECT oi.item_name, COUNT(oi.id) AS order_count, SUM(oi.quantity) AS total_qty, SUM(oi.total_price) AS revenue
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    WHERE o.type = 'ORDER' AND o.status != 'CANCELLED'
      AND o.created_at >= datetime('now', '-45 days')
    GROUP BY LOWER(TRIM(oi.item_name))
    ORDER BY order_count DESC, revenue DESC
    LIMIT 10
  `).all();

  const recentCustomerChats = db.prepare(`
    SELECT message_text
    FROM chat_messages
    WHERE sender_type = 'CUSTOMER' AND LENGTH(TRIM(message_text)) >= 12
    ORDER BY created_at DESC
    LIMIT 25
  `).all().map(r => String(r.message_text || '').slice(0, 140));

  const recentPosts = db.prepare(`
    SELECT title, topic FROM fanpage_ai_posts ORDER BY created_at DESC LIMIT 8
  `).all();

  return { topProducts, recentCustomerChats, recentPosts };
}

const DEMAND_ANALYSIS_SCHEMA = {
  type: 'object',
  properties: {
    market_summary: { type: 'string', description: 'Tóm tắt xu hướng nhu cầu in ấn nổi bật của khách hàng hiện tại (2-3 câu ngắn gọn)' },
    topics: {
      type: 'array',
      description: '3 đến 4 chủ đề bài đăng Fanpage có tỷ lệ ra đơn cao nhất',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Tiêu đề ngắn gọn hấp dẫn' },
          angle: { type: 'string', description: 'Góc tiếp cận / nỗi đau khách hàng' },
          target_audience: { type: 'string', description: 'Nhóm khách hàng mục tiêu' },
          recommended_media: { type: 'string', enum: ['IMAGE', 'VIDEO'] },
          best_time_slot: { type: 'string', description: 'Khung giờ vàng đề xuất (VD: 09:30 hoặc 19:30)' }
        },
        required: ['title', 'angle', 'target_audience', 'recommended_media']
      }
    }
  },
  required: ['market_summary', 'topics']
};

async function runDemandAnalysis() {
  const cfg = getFanpageSettings();
  const biz = gatherRealBusinessDemandData();
  const vnNow = getVnNow();
  const monthStr = `${vnNow.getUTCMonth() + 1}/${vnNow.getUTCFullYear()}`;

  const prompt = `Bạn là Chuyên gia Phân tích Nhu cầu Marketing (AI Demand Analyst) cho ${cfg.company_name || 'Công ty TNHH TM DV In Tia Chớp'} (TP.HCM).
Tháng hiện tại: ${monthStr}.
Phong cách thương hiệu: ${cfg.fanpage_ai_brand_voice || ''}

Dữ liệu bán hàng thật 45 ngày qua trên ERP:
${biz.topProducts.length ? biz.topProducts.map(p => `- ${p.item_name}: ${p.order_count} đơn, SL ${p.total_qty}`).join('\n') : '- (Chưa nhiều dữ liệu — hãy tập trung các dịch vụ chủ lực: In tờ rơi, Namecard, Tem nhãn decal, Menu, Tài liệu, Standee/PP)'}

Tin nhắn hỏi hàng gần đây từ khách hàng (Zalo/Facebook):
${biz.recentCustomerChats.length ? biz.recentCustomerChats.slice(0, 15).map(m => `- "${m}"`).join('\n') : '- (Chưa có tin nhắn gần đây)'}

Các bài đã viết gần đây (tránh trùng lặp):
${biz.recentPosts.length ? biz.recentPosts.map(p => `- ${p.title}`).join('\n') : '- (Chưa có bài nào)'}

Hãy phân tích nhu cầu thật và đề xuất 4 chủ đề bài đăng Fanpage Facebook có khả năng ra đơn tốt nhất lúc này.`;

  const out = await aiProvider.generateTextWithFallback({
    prompt: `${prompt}\n\nTrả về DUY NHẤT JSON { "market_summary": "", "hot_products": [], "customer_pain_points": [], "suggested_topics": [{ "topic": "", "angle": "", "media_type": "IMAGE"|"VIDEO" }] }.`,
    jsonMode: true,
    geminiRunner: async () => {
      const { ai, model } = getGeminiClient();
      const interaction = await ai.interactions.create({
        model,
        input: prompt,
        response_format: { type: 'text', mime_type: 'application/json', schema: DEMAND_ANALYSIS_SCHEMA },
        store: false
      });
      return (interaction.output_text || '{}').trim();
    }
  });

  const raw = String(out.text || '{}').replace(/```(?:json)?|```/gi, '').trim();
  const s = raw.indexOf('{'), e = raw.lastIndexOf('}');
  const parsed = JSON.parse(s >= 0 && e > s ? raw.slice(s, e + 1) : raw);
  const payload = { analyzed_at: new Date().toISOString(), ...parsed };
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('fanpage_ai_last_analysis_json', JSON.stringify(payload));
  logAgent('ANALYST', 'Phân tích nhu cầu khách hàng', parsed.market_summary || 'Đã đề xuất chủ đề mới');
  return payload;
}

// ==========================================
// 2B. CONTENT MIX 50/30/20 (XOAY VÒNG TUYẾN BÀI TĂNG VIEW & LIKE)
// ==========================================
const CONTENT_PILLARS = {
  TIPS: {
    code: 'TIPS',
    label: '💡 Mẹo & Kiến Thức In Ấn',
    guide: 'Chia sẻ mẹo thực tế cực hữu ích giúp khách tránh mất tiền oan khi đi in (lỗi file Canva, cách chọn định lượng giấy, mẹo tối ưu số lượng Offset vs KTS). KHÔNG bán hàng lộ liễu; kết bài bằng 1 câu hỏi mở để kích khách bình luận & lưu bài.'
  },
  BTS_VIDEO: {
    code: 'BTS_VIDEO',
    label: '🎬 Hậu Trường Xưởng / Reels',
    guide: 'Viết caption siêu ngắn gọn (80–140 từ), bắt mắt cho video/ảnh hậu trường máy in đang chạy, bế demi, cán màng, thành phẩm sắc nét tại xưởng. Tạo cảm giác đã mắt, tin cậy, khuyến khích người xem thả tim & hỏi thăm.'
  },
  COMPARE: {
    code: 'COMPARE',
    label: '⚖️ So Sánh Chất Liệu & Giá',
    guide: 'So sánh trực quan 2 lựa chọn khách hay phân vân (VD: Màng mờ vs Màng bóng, Giấy C150 vs C300, In nhanh KTS vs In Offset). Kết bài hỏi: "Bạn thích loại A hay loại B? Comment bên dưới nhé!" để kéo bình luận.'
  },
  CASE_STUDY: {
    code: 'CASE_STUDY',
    label: '⭐ Thành Phẩm & Câu Chuyện Khách',
    guide: 'Kể ngắn gọn 1 câu chuyện đơn hàng thực tế đã in cho quán cafe/công ty/shop: vấn đề ban đầu → giải pháp giấy & gia công của In Tia Chớp → kết quả ấn tượng.'
  },
  SALES: {
    code: 'SALES',
    label: '🔥 Ưu Đãi & Chốt Đơn Trực Tiếp',
    guide: 'Bài giới thiệu dịch vụ chủ lực kèm lợi thế giá tận xưởng, in nhanh lấy liền, kiểm tra file miễn phí và lời kêu gọi nhắn tin nhận báo giá ngay.'
  }
};

// ==========================================
// 2C. #2 CLOSED-LOOP PERFORMANCE FEEDBACK (HỌC TỪ SỐ LIỆU TƯƠNG TÁC THẬT FACEBOOK)
// ==========================================
function getPillarPerformanceStats() {
  const rows = db.prepare(`
    SELECT COALESCE(NULLIF(content_pillar, ''), 'TIPS') AS pillar,
           COUNT(*) AS post_count,
           ROUND(AVG(COALESCE(fb_likes, 0)), 1) AS avg_likes,
           ROUND(AVG(COALESCE(fb_comments, 0)), 1) AS avg_comments,
           ROUND(AVG(COALESCE(fb_shares, 0)), 1) AS avg_shares,
           ROUND(AVG(COALESCE(engagement_score, 0)), 1) AS avg_score
    FROM fanpage_ai_posts
    WHERE status = 'PUBLISHED' AND metrics_synced_at IS NOT NULL
    GROUP BY pillar
    ORDER BY avg_score DESC
  `).all();
  return rows.map(r => ({
    ...r,
    label: CONTENT_PILLARS[r.pillar]?.label || r.pillar
  }));
}

function formatClosedLoopFeedbackBlock() {
  const stats = getPillarPerformanceStats();
  if (!stats.length) return '';
  const topPosts = db.prepare(`
    SELECT title, content_pillar, fb_likes, fb_comments, fb_shares, engagement_score
    FROM fanpage_ai_posts
    WHERE status = 'PUBLISHED' AND engagement_score > 0
    ORDER BY engagement_score DESC
    LIMIT 3
  `).all();
  let block = '\n📈 DỮ LIỆU HIỆU QUẢ THỰC TẾ TỪ FANPAGE (Closed-Loop — hãy học theo phong cách bài tương tác cao):\n';
  stats.slice(0, 3).forEach(s => {
    block += `- Tuyến ${s.label}: TB ${s.avg_likes} like, ${s.avg_comments} bình luận, ${s.avg_shares} chia sẻ (điểm ${s.avg_score})\n`;
  });
  if (topPosts.length) {
    block += 'Bài viết từng kéo tương tác tốt nhất trên Page:\n' +
      topPosts.map(p => `  • "${p.title}" (${p.fb_likes} like, ${p.fb_comments} cmt, ${p.fb_shares} share)`).join('\n');
  }
  return block;
}

// Tự động xoay vòng theo tỷ lệ kéo tương tác + ưu tiên tuyến bài có điểm Closed-Loop cao nhất
function pickNextContentPillar(preferred = '') {
  if (preferred && CONTENT_PILLARS[preferred]) return CONTENT_PILLARS[preferred];
  const recent = db.prepare('SELECT content_pillar FROM fanpage_ai_posts ORDER BY created_at DESC LIMIT 5').all().map(r => r.content_pillar);
  const stats = getPillarPerformanceStats();
  const baseRotation = ['TIPS', 'BTS_VIDEO', 'COMPARE', 'CASE_STUDY', 'SALES'];
  // Nếu đã có dữ liệu thật từ Facebook, đưa tuyến hiệu quả nhất lên đầu danh sách ưu tiên (nhưng vẫn tránh lặp 2 bài liên tiếp)
  const ranked = stats.length
    ? [...new Set([...stats.map(s => s.pillar).filter(k => CONTENT_PILLARS[k]), ...baseRotation])]
    : baseRotation;
  for (const code of ranked) {
    if (!recent.slice(0, 2).includes(code)) return CONTENT_PILLARS[code];
  }
  return CONTENT_PILLARS[ranked[recent.length % ranked.length]];
}

// ==========================================
// 3. NHÂN VIÊN AI #2: COPYWRITER VIẾT BÀI + PROMPT ẢNH/VIDEO
// ==========================================
const POST_DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Tiêu đề bài viết ngắn gọn (tối đa 12 từ)' },
    content: { type: 'string', description: 'Nội dung bài đăng Facebook hoàn chỉnh bằng tiếng Việt, có hook thu hút, bullet dễ đọc, emoji tinh tế, CTA rõ ràng kèm hotline' },
    hashtags: { type: 'string', description: 'Chuỗi 5-7 hashtag ngành in cách nhau bằng dấu cách' },
    media_suggestion: { type: 'string', description: 'Gợi ý cụ thể bằng tiếng Việt về hình ảnh hoặc video thực tế nên chụp/quay tại xưởng hoặc đính kèm cho bài viết này (góc chụp, ánh sáng, đạo cụ, kịch bản quay 5-15 giây)' },
    image_prompt: { type: 'string', description: 'Detailed English commercial studio photography prompt (no garbled text, high-end lighting, clean composition) illustrating this printing product for Facebook ad' },
    video_prompt: { type: 'string', description: 'Detailed English 8-second cinematic promotional commercial video prompt showing printing craftsmanship, crisp motion, warm studio lighting' }
  },
  required: ['title', 'content', 'hashtags', 'media_suggestion', 'image_prompt', 'video_prompt']
};

async function runCopywriter({ topic = '', angle = '', mediaType = 'IMAGE', demandInsight = '', revisionHint = '', pillarCode = '' } = {}) {
  const cfg = getFanpageSettings();
  const hotline = cfg.company_hotline || '0917 667 937';
  const company = cfg.company_name || 'In Tia Chớp';
  const memoryBlock = harness.formatMemoryPromptBlock('FANPAGE');
  const feedbackBlock = formatClosedLoopFeedbackBlock();
  const pillar = pickNextContentPillar(pillarCode);
  const useFirstComment = cfg.fanpage_ai_auto_first_comment !== '0';

  const prompt = `Bạn là Nhân viên AI Copywriter cao cấp phụ trách tăng tương tác (Like / Comment / Share / View) cho Fanpage Facebook của ${company}.
Phong cách thương hiệu: ${cfg.fanpage_ai_brand_voice || ''}
Hotline / Zalo đặt in: ${hotline}.${memoryBlock}${feedbackBlock}

Tuyến nội dung (Content Mix 50/30/20): ${pillar.label}
Hướng dẫn tuyến bài: ${pillar.guide}
Chủ đề bài viết: ${topic || 'Dịch vụ in ấn nhanh & Offset giá tận xưởng cho doanh nghiệp'}
Góc tiếp cận / Nỗi đau khách hàng: ${angle || 'Cần in đẹp, đúng màu, giao nhanh đúng hẹn, kiểm tra file miễn phí'}
Định dạng dự kiến: ${mediaType}
${revisionHint ? `\n⚠️ YÊU CẦU CHỈNH SỬA TỪ AI GUARDRAIL (BẮT BUỘC KHẮC PHỤC):\n${revisionHint}\n` : ''}
Yêu cầu tối ưu thuật toán Facebook để TĂNG VIEW & TĂNG LIKE:
1. 2 dòng mở đầu phải là câu HOOK gây tò mò / đánh đúng nỗi đau (KHÔNG mở đầu kiểu "Chào cả nhà").
2. Độ dài vừa đẹp (120–220 từ), chia đoạn thoáng, dùng emoji tinh tế, kết bài bằng 1 câu hỏi mở ngắn để kích khách bình luận.
3. ${useFirstComment ? 'TUYỆT ĐỐI KHÔNG chèn link website (https://...) hay khối địa chỉ dài vào thân bài chính (vì hệ thống sẽ tự thả thông tin liên hệ & link đặt in ở Bình Luận Đầu Tiên để Facebook không bóp reach!).' : 'KHÔNG cần tự viết khối địa chỉ/hotline cuối bài (hệ thống sẽ tự gắn khối cố định ở cuối).'}
4. Viết 4–5 hashtag ngành in sát chủ đề nhất.
5. Viết media_suggestion bằng tiếng Việt thật cụ thể, dễ làm ngay tại xưởng (VD: nên chụp ảnh thành phẩm góc 45 độ trên bàn gỗ hay quay clip cận cảnh máy bế/máy in 10 giây, cần giữ điểm nhấn gì để hút mắt người lướt Facebook).
6. Viết image_prompt và video_prompt bằng tiếng Anh sắc nét (phong cách studio thương mại ngành in) để dùng trực tiếp với AI tạo ảnh/video.`;

  const out = await aiProvider.generateTextWithFallback({
    prompt: `${prompt}\n\nTrả về DUY NHẤT JSON { "title": "", "content": "", "hashtags": "", "media_suggestion": "", "image_prompt": "", "video_prompt": "" }.`,
    jsonMode: true,
    geminiRunner: async () => {
      const { ai, model } = getGeminiClient();
      const interaction = await ai.interactions.create({
        model,
        input: prompt,
        response_format: { type: 'text', mime_type: 'application/json', schema: POST_DRAFT_SCHEMA },
        store: false
      });
      return (interaction.output_text || '{}').trim();
    }
  });

  const raw = String(out.text || '{}').replace(/```(?:json)?|```/gi, '').trim();
  const s = raw.indexOf('{'), e = raw.lastIndexOf('}');
  const parsed = JSON.parse(s >= 0 && e > s ? raw.slice(s, e + 1) : raw);
  const footer = String(cfg.fanpage_ai_contact_footer || '').trim();
  let finalContent = String(parsed.content || '').trim();
  let firstComment = '';

  if (useFirstComment) {
    // Tách khối liên hệ & link đặt in sang Bình luận đầu tiên để tối đa Organic Reach!
    firstComment = footer || `📞 Hotline / Zalo báo giá nhanh: ${hotline}`;
  } else if (footer && !finalContent.includes(footer)) {
    finalContent = `${finalContent}\n\n${footer}`;
  }

  logAgent('COPYWRITER', `Viết bài (${pillar.label})`, parsed.title || topic);
  return { ...parsed, content: finalContent, first_comment: firstComment, content_pillar: pillar.code, demandInsight };
}

// ==========================================
// 4. NHÂN VIÊN AI #3: DESIGNER TẠO ẢNH (gemini-nano-banana-2.1)
// ==========================================
async function runImageDesigner(imagePrompt, postId) {
  const orCfg = aiProvider.getOpenRouterConfig();
  let lastErr = null;
  let imgObj = null;

  const tryOpenRouterImg = async () => {
    const res = await aiProvider.callOpenRouterImage({ prompt: imagePrompt });
    return { data: res.buffer.toString('base64'), mime_type: res.mimeType, provider: 'OPENROUTER' };
  };

  if (orCfg.ai_primary_provider === 'OPENROUTER' && orCfg.has_openrouter_key) {
    imgObj = await tryOpenRouterImg();
  } else if (orCfg.gemini_api_key) {
    const { ai } = getGeminiClient('v1beta');
    const imageModels = ['gemini-nano-banana-2.1', 'gemini-3.1-flash-lite-image'];
    for (const imgModel of imageModels) {
      try {
        const interaction = await ai.interactions.create({
          model: imgModel,
          response_modalities: ['image'],
          input: imagePrompt
        });
        imgObj = interaction.output_image || null;
        if (!imgObj && Array.isArray(interaction.steps)) {
          for (const step of interaction.steps) {
            if (step.type === 'model_output' && Array.isArray(step.content)) {
              const hit = step.content.find(c => c.type === 'image' && c.data);
              if (hit) { imgObj = hit; break; }
            }
          }
        }
        if (imgObj && imgObj.data) break;
      } catch (e) {
        lastErr = e;
      }
    }
  }

  // Tự động chuyển sang OpenRouter Image nếu Gemini Free Tier chặn (limit = 0 / 429 / lỗi)
  if ((!imgObj || !imgObj.data) && orCfg.has_openrouter_key && orCfg.openrouter_fallback_enabled) {
    try {
      console.warn(`🔄 [Fanpage AI Designer] Gemini tạo ảnh không khả dụng (${lastErr?.message || 'trống'}) → tự động chuyển sang OpenRouter (${orCfg.openrouter_image_model})`);
      imgObj = await tryOpenRouterImg();
    } catch (orErr) {
      lastErr = orErr;
    }
  }

  if (!imgObj || !imgObj.data) {
    const rawMsg = String(lastErr?.message || '');
    if (rawMsg.includes('Free Tier') || rawMsg.includes('429')) {
      throw new Error('API Key Google AI Studio đang ở gói Miễn phí (Free Tier) nên Google khóa tạo ảnh tự động (limit = 0). Bạn hãy nhập OpenRouter API Key trong Admin → Trợ Lý AI để tự động chuyển sang OpenRouter, HOẶC bấm nút "📁 Tải Ảnh/Video" trên thẻ bài để gắn ảnh thật tại xưởng nhé!');
    }
    throw new Error(rawMsg || 'AI Designer không trả về dữ liệu ảnh. Vui lòng thử lại.');
  }

  const ext = String(imgObj.mime_type || '').includes('jpeg') ? 'jpg' : 'png';
  const fileName = `img_${postId}_${Date.now()}.${ext}`;
  fs.writeFileSync(path.join(MEDIA_DIR, fileName), Buffer.from(imgObj.data, 'base64'));
  const url = `/uploads/fanpage/${fileName}`;
  logAgent('DESIGNER', `Tạo ảnh quảng cáo AI${imgObj.provider === 'OPENROUTER' ? ' (OpenRouter)' : ''}`, fileName);
  return url;
}

// ==========================================
// 5. NHÂN VIÊN AI #4: VIDEO PRODUCER (gemini-omni-1.2-flash)
// ==========================================
async function startVideoGenerationForPost(postId, videoPrompt, aspectRatio = '16:9', durationSeconds = 8) {
  const { ai } = getGeminiClient('v1beta');
  db.prepare("UPDATE fanpage_ai_posts SET video_status = 'GENERATING', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(postId);

  try {
    const initial = await ai.interactions.create({
      model: 'gemini-omni-1.2-flash',
      response_modalities: ['video'],
      generation_config: {
        video_config: {
          aspect_ratio: aspectRatio === '9:16' ? '9:16' : '16:9',
          duration_seconds: Math.min(15, Math.max(3, Number(durationSeconds) || 8)),
          resolution: '720p'
        }
      },
      input: videoPrompt,
      background: true
    });

    db.prepare('UPDATE fanpage_ai_posts SET video_interaction_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(initial.id || '', postId);
    logAgent('VIDEO_PRODUCER', 'Bắt đầu tạo video AI', `Post ${postId} • Interaction ${initial.id || ''}`);

    // Chạy vòng poll nền để tự tải video khi Gemini hoàn tất
    pollVideoInteraction(postId, initial.id).catch(err => {
      db.prepare("UPDATE fanpage_ai_posts SET video_status = 'FAILED', fb_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .run('Lỗi tạo video: ' + err.message, postId);
      logAgent('VIDEO_PRODUCER', 'Tạo video thất bại', err.message, 'ERROR');
    });

    return { interaction_id: initial.id, status: 'GENERATING' };
  } catch (err) {
    db.prepare("UPDATE fanpage_ai_posts SET video_status = 'FAILED', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(postId);
    logAgent('VIDEO_PRODUCER', 'Không thể khởi tạo video AI', err.message, 'ERROR');
    throw err;
  }
}

async function pollVideoInteraction(postId, interactionId) {
  if (!interactionId) return;
  const { ai } = getGeminiClient('v1beta');
  for (let attempt = 0; attempt < 45; attempt++) {
    await new Promise(r => setTimeout(r, 8000));
    const res = await ai.interactions.get(interactionId);
    if (res.status === 'completed') {
      let vidObj = res.output_video || null;
      if (!vidObj && Array.isArray(res.steps)) {
        for (const step of res.steps) {
          if (step.type === 'model_output' && Array.isArray(step.content)) {
            const hit = step.content.find(c => c.type === 'video' && (c.data || c.uri));
            if (hit) { vidObj = hit; break; }
          }
        }
      }
      if (!vidObj) throw new Error('Video hoàn tất nhưng không tìm thấy dữ liệu video trả về.');
      const fileName = `vid_${postId}_${Date.now()}.mp4`;
      const fullPath = path.join(MEDIA_DIR, fileName);
      if (vidObj.data) {
        fs.writeFileSync(fullPath, Buffer.from(vidObj.data, 'base64'));
      } else if (vidObj.uri) {
        const aiCfg = getAIConfig();
        const dl = await fetch(vidObj.uri, { headers: { 'x-goog-api-key': aiCfg.gemini_api_key } });
        if (!dl.ok) throw new Error(`Tải video thất bại (${dl.status})`);
        fs.writeFileSync(fullPath, Buffer.from(await dl.arrayBuffer()));
      }
      const url = `/uploads/fanpage/${fileName}`;
      db.prepare("UPDATE fanpage_ai_posts SET video_url = ?, media_type = 'VIDEO', video_status = 'READY', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .run(url, postId);
      logAgent('VIDEO_PRODUCER', 'Hoàn tất tạo video AI', fileName);
      return;
    }
    if (res.status === 'failed' || res.status === 'cancelled') {
      throw new Error(res.error?.message || `Trạng thái: ${res.status}`);
    }
  }
  throw new Error('Quá thời gian chờ tạo video AI.');
}

// ==========================================
// 6. NHÂN VIÊN AI #5: PUBLISHER ĐĂNG BÀI LÊN FACEBOOK FANPAGE
// ==========================================
async function downloadRemoteMediaBuffer(rawUrl, kind = 'IMAGE') {
  const driveId = gdrive.extractDriveFileId(rawUrl);
  const candidates = [];
  if (driveId) {
    candidates.push(`https://drive.usercontent.google.com/download?id=${driveId}&export=download&confirm=t`);
    candidates.push(gdrive.buildDriveLinks(driveId).direct_url);
    if (kind === 'IMAGE') candidates.push(`https://lh3.googleusercontent.com/d/${driveId}=w2048`);
  } else {
    candidates.push(rawUrl);
  }

  for (const url of candidates) {
    try {
      await assertSafePublicUrlAsync(url);
      const r = await fetch(url, { redirect: 'follow' });
      if (!r.ok) continue;
      const ct = String(r.headers.get('content-type') || '').toLowerCase();
      // Bỏ qua nếu Google Drive trả về trang HTML cảnh báo/đăng nhập thay vì file ảnh/video thật
      if (ct.includes('text/html')) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length) continue;
      if (kind === 'VIDEO' && buf.length > 65 * 1024 * 1024) return null; // quá 65MB thì dùng file_url
      const mime = kind === 'VIDEO'
        ? (ct.startsWith('video/') ? ct.split(';')[0] : 'video/mp4')
        : (ct.startsWith('image/') ? ct.split(';')[0] : 'image/jpeg');
      const ext = mime.includes('png') ? 'png' : (mime.includes('webp') ? 'webp' : (kind === 'VIDEO' ? 'mp4' : 'jpg'));
      return { buf, mime, fileName: `media_${Date.now()}.${ext}` };
    } catch (_) {}
  }
  return null;
}

async function publishSinglePageOnce(post, fullCaption, ch) {
  const baseUrl = `https://graph.facebook.com/v20.0/${encodeURIComponent(ch.page_id)}`;
  let fbResp = null;

  if (post.media_type === 'VIDEO' && post.video_url) {
    if (/^https?:\/\//i.test(post.video_url)) {
      const dl = await downloadRemoteMediaBuffer(post.video_url, 'VIDEO');
      if (dl) {
        const form = new FormData();
        form.append('access_token', ch.access_token);
        form.append('description', fullCaption);
        form.append('title', post.title || 'In Tia Chớp');
        form.append('source', new Blob([dl.buf], { type: dl.mime }), dl.fileName);
        const r = await fetch(`${baseUrl}/videos`, { method: 'POST', body: form });
        fbResp = await r.json();
        if (!r.ok || fbResp.error) throw new Error(fbResp.error?.message || `Facebook API lỗi ${r.status}`);
      } else {
        const driveId = gdrive.extractDriveFileId(post.video_url);
        const fbFileUrl = driveId
          ? `https://drive.usercontent.google.com/download?id=${driveId}&export=download&confirm=t`
          : post.video_url;
        const r = await fetch(`${baseUrl}/videos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            access_token: ch.access_token,
            file_url: fbFileUrl,
            description: fullCaption,
            title: post.title || 'In Tia Chớp'
          })
        });
        fbResp = await r.json();
        if (!r.ok || fbResp.error) throw new Error(fbResp.error?.message || `Facebook API lỗi ${r.status}`);
      }
    } else {
      const localVid = path.join(__dirname, '..', post.video_url.replace(/^\/+/, ''));
      if (!fs.existsSync(localVid)) throw new Error('Không tìm thấy file video trên máy chủ');
      const form = new FormData();
      form.append('access_token', ch.access_token);
      form.append('description', fullCaption);
      form.append('title', post.title || 'In Tia Chớp');
      form.append('source', new Blob([fs.readFileSync(localVid)], { type: 'video/mp4' }), path.basename(localVid));
      const r = await fetch(`${baseUrl}/videos`, { method: 'POST', body: form });
      fbResp = await r.json();
      if (!r.ok || fbResp.error) throw new Error(fbResp.error?.message || `Facebook API lỗi ${r.status}`);
    }
  } else if (post.media_type === 'IMAGE' && post.media_url) {
    if (/^https?:\/\//i.test(post.media_url)) {
      // Tải trực tiếp binary ảnh từ Google Drive/URL về server rồi đẩy multipart lên Facebook (tránh lỗi Facebook #2 khi tự tải link Drive!)
      const dl = await downloadRemoteMediaBuffer(post.media_url, 'IMAGE');
      if (dl) {
        const form = new FormData();
        form.append('access_token', ch.access_token);
        form.append('caption', fullCaption);
        form.append('source', new Blob([dl.buf], { type: dl.mime }), dl.fileName);
        const r = await fetch(`${baseUrl}/photos`, { method: 'POST', body: form });
        fbResp = await r.json();
        if (!r.ok || fbResp.error) throw new Error(fbResp.error?.message || `Facebook API lỗi ${r.status}`);
      } else {
        const driveId = gdrive.extractDriveFileId(post.media_url);
        const fbImgUrl = driveId ? `https://lh3.googleusercontent.com/d/${driveId}=w2048` : post.media_url;
        const r = await fetch(`${baseUrl}/photos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            access_token: ch.access_token,
            url: fbImgUrl,
            caption: fullCaption
          })
        });
        fbResp = await r.json();
        if (!r.ok || fbResp.error) throw new Error(fbResp.error?.message || `Facebook API lỗi ${r.status}`);
      }
    } else {
      const localImg = path.join(__dirname, '..', post.media_url.replace(/^\/+/, ''));
      if (!fs.existsSync(localImg)) throw new Error('Không tìm thấy file ảnh trên máy chủ');
      const mime = localImg.endsWith('.jpg') ? 'image/jpeg' : 'image/png';
      const form = new FormData();
      form.append('access_token', ch.access_token);
      form.append('caption', fullCaption);
      form.append('source', new Blob([fs.readFileSync(localImg)], { type: mime }), path.basename(localImg));
      const r = await fetch(`${baseUrl}/photos`, { method: 'POST', body: form });
      fbResp = await r.json();
      if (!r.ok || fbResp.error) throw new Error(fbResp.error?.message || `Facebook API lỗi ${r.status}`);
    }
  } else {
    const r = await fetch(`${baseUrl}/feed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: fullCaption, access_token: ch.access_token })
    });
    fbResp = await r.json();
    if (!r.ok || fbResp.error) throw new Error(fbResp.error?.message || `Facebook API lỗi ${r.status}`);
  }

  const fbPostId = fbResp.post_id || fbResp.id || '';
  const fcResult = await postFirstCommentToFacebook(post, fbPostId, ch);
  return {
    channel_id: ch.id,
    page_id: ch.page_id,
    page_name: ch.name || ch.page_id,
    fb_post_id: fbPostId,
    fb_first_comment_id: fcResult.comment_id || '',
    first_comment_message: fcResult.message || '',
    first_comment_error: fcResult.error || ''
  };
}

async function publishSinglePage(post, fullCaption, ch) {
  try {
    return await publishSinglePageOnce(post, fullCaption, ch);
  } catch (err) {
    // Tự thử lại 1 lần sau 2.5 giây nếu gặp lỗi tạm thời (#2 An unexpected error has occurred) của Facebook
    if (/unexpected error|retry your request later|temporarily unavailable/i.test(String(err.message || ''))) {
      await new Promise(r => setTimeout(r, 2500));
      return await publishSinglePageOnce(post, fullCaption, ch);
    }
    throw err;
  }
}

async function publishPostToFacebook(postId) {
  const post = db.prepare('SELECT * FROM fanpage_ai_posts WHERE id = ?').get(postId);
  if (!post) throw new Error('Không tìm thấy bài viết');
  const targets = resolveTargetChannelsForPost(post);
  if (!targets.length) {
    throw new Error('Chưa kết nối Fanpage Facebook nào (thiếu Page ID hoặc Page Access Token trong Quản Trị → Kết Nối CSKH).');
  }

  const fullCaption = [post.content, post.hashtags].filter(Boolean).join('\n\n').trim();
  const resultsMap = parseJsonSafe(post.fb_post_ids_json, {});
  const okList = [];
  const errList = [];
  let savedFirstComment = post.first_comment || '';

  for (const ch of targets) {
    try {
      const resPage = await publishSinglePage(post, fullCaption, ch);
      resultsMap[ch.id] = {
        page_id: resPage.page_id,
        page_name: resPage.page_name,
        fb_post_id: resPage.fb_post_id,
        fb_first_comment_id: resPage.fb_first_comment_id,
        error: resPage.first_comment_error ? `First Comment lỗi: ${resPage.first_comment_error}` : ''
      };
      if (resPage.first_comment_message) savedFirstComment = resPage.first_comment_message;
      okList.push(resPage);
      logAgent('PUBLISHER', `Đăng bài thành công lên ${ch.name}`, `${post.title} (FB ID: ${resPage.fb_post_id})`);
    } catch (pageErr) {
      resultsMap[ch.id] = {
        page_id: ch.page_id,
        page_name: ch.name || ch.page_id,
        fb_post_id: '',
        fb_first_comment_id: '',
        error: pageErr.message
      };
      errList.push(`${ch.name}: ${pageErr.message}`);
      logAgent('PUBLISHER', `Đăng bài lên ${ch.name} thất bại`, `${post.title}: ${pageErr.message}`, 'ERROR');
    }
  }

  if (okList.length === 0) {
    const combinedErr = errList.join(' | ');
    db.prepare("UPDATE fanpage_ai_posts SET status = 'FAILED', fb_error = ?, fb_post_ids_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(combinedErr, JSON.stringify(resultsMap), post.id);
    throw new Error(combinedErr || 'Đăng bài thất bại trên tất cả Fanpage');
  }

  const primary = okList[0];
  const fcErrors = okList.filter(x => x.first_comment_error).map(x => `${x.page_name}: First Comment lỗi: ${x.first_comment_error}`);
  const finalErrorNote = [...errList, ...fcErrors].join(' | ');

  // Tự động đăng bài chuẩn SEO lên Website WordPress (nếu đã bật trong cài đặt)
  let wpPostId = post.wp_post_id || '';
  let wpPostUrl = post.wp_post_url || '';
  let wpError = '';
  const wpCfg = wordpress.getWordPressConfig();
  if (wpCfg.enabled && !wpPostId && wpCfg.username && wpCfg.app_password) {
    try {
      const wpRes = await wordpress.publishPostToWordPress(post);
      wpPostId = wpRes.wp_post_id;
      wpPostUrl = wpRes.wp_post_url;
      logAgent('PUBLISHER', '🌐 Đã tự động đăng bài chuẩn SEO lên Website WordPress', `${post.title} → ${wpPostUrl}`);
    } catch (wpErr) {
      wpError = wpErr.message;
      logAgent('PUBLISHER', '❌ Lỗi đăng bài lên Website WordPress', `${post.title}: ${wpErr.message}`, 'ERROR');
    }
  }

  db.prepare(`
    UPDATE fanpage_ai_posts
    SET status = 'PUBLISHED', published_at = CURRENT_TIMESTAMP,
        fb_post_id = ?, first_comment = ?, fb_first_comment_id = ?,
        fb_post_ids_json = ?, wp_post_id = ?, wp_post_url = ?, fb_error = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    primary.fb_post_id,
    savedFirstComment,
    primary.fb_first_comment_id || '',
    JSON.stringify(resultsMap),
    wpPostId,
    wpPostUrl,
    [finalErrorNote, wpError ? `WordPress lỗi: ${wpError}` : ''].filter(Boolean).join(' | '),
    post.id
  );

  const pagesSummary = okList.map(x => x.page_name).join(', ');
  notifyFanpageTelegram(
    `🚀 <b>AI FANPAGE ĐÃ TỰ ĐĂNG BÀI LÊN ${okList.length}/${targets.length} FANPAGE!</b>\n` +
    `📝 <b>${post.title}</b>\n` +
    `📌 Fanpage: <b>${pagesSummary}</b>` +
    (okList.some(x => x.fb_first_comment_id) ? '\n💬 Đã tự thả Bình luận đầu tiên!' : '') +
    (wpPostUrl ? `\n🌐 Đã tự đăng chuẩn SEO lên Website: ${wpPostUrl}` : '') +
    (finalErrorNote ? `\n⚠️ Lưu ý: ${finalErrorNote}` : '')
  ).catch(() => {});

  return {
    success: true,
    fb_post_id: primary.fb_post_id,
    fb_first_comment_id: primary.fb_first_comment_id,
    wp_post_id: wpPostId,
    wp_post_url: wpPostUrl,
    published_pages: okList.length,
    total_pages: targets.length,
    results: resultsMap,
    first_comment_error: finalErrorNote
  };
}

// ==========================================
// 6A. HELPER THẢ BÌNH LUẬN ĐẦU TIÊN (AUTO FIRST-COMMENT)
// ==========================================
async function postFirstCommentToFacebook(post, fbPostId, ch, overrideMessage = '') {
  if (!fbPostId || !ch || !ch.access_token) return { ok: false, skipped: true, comment_id: '', error: '' };
  const cfg = getFanpageSettings();
  const autoEnabled = cfg.fanpage_ai_auto_first_comment !== '0';
  let firstCommentText = String(overrideMessage || post.first_comment || '').trim();
  if (!firstCommentText && autoEnabled) {
    // Tự động lấy khối thông tin liên hệ cố định nếu bài cũ chưa điền sẵn ô first_comment
    const footer = String(cfg.fanpage_ai_contact_footer || '').trim();
    const hotline = cfg.company_hotline || '0917 667 937';
    firstCommentText = footer || `📞 Hotline / Zalo báo giá nhanh: ${hotline}`;
  }
  if (!firstCommentText) return { ok: false, skipped: true, comment_id: '', error: '' };

  try {
    const fcRes = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(fbPostId)}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: firstCommentText, access_token: ch.access_token })
    });
    const fcJson = await fcRes.json();
    if (fcRes.ok && fcJson.id) {
      logAgent('PUBLISHER', '💬 Đã tự thả Bình luận đầu tiên (First Comment)', `${post.title} (Comment ID: ${fcJson.id})`);
      return { ok: true, comment_id: fcJson.id, message: firstCommentText, error: '' };
    }
    const errMsg = fcJson?.error?.message || `Facebook API lỗi HTTP ${fcRes.status}`;
    logAgent('PUBLISHER', '❌ Lỗi thả Bình luận đầu tiên (First Comment)', `${post.title}: ${errMsg}`, 'ERROR');
    return { ok: false, comment_id: '', message: firstCommentText, error: errMsg };
  } catch (fcErr) {
    logAgent('PUBLISHER', '❌ Lỗi thả Bình luận đầu tiên (First Comment)', `${post.title}: ${fcErr.message}`, 'ERROR');
    return { ok: false, comment_id: '', message: firstCommentText, error: fcErr.message };
  }
}

// ==========================================
// 6B. AUTO-REPLY BÌNH LUẬN TRÊN FANPAGE (KÉO TƯƠNG TÁC & TĂNG VIEW)
// ==========================================
async function syncAndAutoReplyComments({ force = false } = {}) {
  const cfg = getFanpageSettings();
  if (!force && cfg.fanpage_ai_auto_reply_comments !== '1') {
    return { skipped: true, replied: 0 };
  }
  const allChannels = getAllFacebookChannels();
  if (!allChannels.length) {
    if (force) throw new Error('Chưa kết nối Fanpage Facebook nào (thiếu Page ID hoặc Access Token).');
    return { skipped: true, replied: 0 };
  }
  const channelById = new Map(allChannels.map(c => [c.id, c]));

  const publishedPosts = db.prepare(`
    SELECT id, title, fb_post_id, fb_post_ids_json FROM fanpage_ai_posts
    WHERE status = 'PUBLISHED' AND fb_post_id != ''
    ORDER BY published_at DESC LIMIT 8
  `).all();
  if (!publishedPosts.length) return { replied: 0, checked_posts: 0 };

  const aiCfg = getAIConfig();
  const ai = aiCfg.gemini_api_key ? new GoogleGenAI({ apiKey: aiCfg.gemini_api_key }) : null;
  const hotline = cfg.company_hotline || '0917 667 937';
  const company = cfg.company_name || 'In Tia Chớp';

  let repliedCount = 0;
  let totalComments = 0;
  const errors = [];
  let checkedTargets = 0;

  for (const post of publishedPosts) {
    const map = parseJsonSafe(post.fb_post_ids_json, {});
    const scanPairs = [];
    for (const [cid, info] of Object.entries(map || {})) {
      if (info && info.fb_post_id && channelById.has(cid)) {
        scanPairs.push({ ch: channelById.get(cid), fbPostId: info.fb_post_id });
      }
    }
    if (!scanPairs.length && post.fb_post_id) {
      scanPairs.push({ ch: allChannels[0], fbPostId: post.fb_post_id });
    }

    for (const { ch, fbPostId } of scanPairs) {
      checkedTargets++;
      try {
        const url = `https://graph.facebook.com/v20.0/${encodeURIComponent(fbPostId)}/comments?fields=id,from,message,created_time&limit=20&access_token=${encodeURIComponent(ch.access_token)}`;
        const r = await fetch(url);
        const data = await r.json();
        if (!r.ok || data.error || !Array.isArray(data.data)) {
          const errMsg = data?.error?.message || `HTTP ${r.status}`;
          errors.push(`[${ch.name}] "${post.title}": ${errMsg}`);
          logAgent('COMMUNITY', `❌ Lỗi đọc bình luận (${ch.name})`, `${post.title}: ${errMsg}`, 'ERROR');
          continue;
        }

        totalComments += data.data.length;
        for (const cmt of data.data) {
          if (!cmt.id || !cmt.message) continue;
          if (cmt.from && String(cmt.from.id) === String(ch.page_id)) continue;
          const already = db.prepare('SELECT 1 FROM fanpage_comment_replies WHERE comment_id = ?').get(cmt.id);
          if (already) continue;

          const commenterName = cmt.from?.name || 'anh/chị';
          let replyText = `Dạ ${company} cảm ơn ${commenterName} đã quan tâm ạ! Em xin phép nhắn tin tư vấn & báo giá chi tiết hoặc anh/chị gọi nhanh Hotline/Zalo ${hotline} để được hỗ trợ ngay nhé!`;

          if (ai || aiProvider.getOpenRouterConfig().has_openrouter_key) {
            try {
              const cmtPrompt = `Bạn là nhân viên CSKH Fanpage ${ch.name || company}. Khách tên "${commenterName}" vừa bình luận dưới bài "${post.title}": "${cmt.message}". Hãy viết 1 câu trả lời bình luận ngắn gọn (1-2 câu tiếng Việt thân thiện, xưng em, gọi anh/chị), giải đáp nhanh và mời nhắn tin hoặc gọi Zalo ${hotline} để nhận báo giá tận xưởng.`;
              const gen = await aiProvider.generateTextWithFallback({
                prompt: cmtPrompt,
                geminiRunner: async () => {
                  const rGen = await ai.interactions.create({ model: 'gemini-3.5-flash-lite', input: cmtPrompt, store: false });
                  return (rGen.output_text || '').trim();
                }
              });
              if (gen.text && gen.text.trim().length >= 10) {
                replyText = gen.text.trim();
              }
            } catch (_) {}
          }

          const repRes = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(cmt.id)}/comments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: replyText, access_token: ch.access_token })
          });
          const repJson = await repRes.json();
          if (repRes.ok && repJson.id) {
            db.prepare(`
              INSERT OR IGNORE INTO fanpage_comment_replies (comment_id, fb_post_id, commenter_name, comment_text, reply_text, reply_id)
              VALUES (?, ?, ?, ?, ?, ?)
            `).run(cmt.id, fbPostId, commenterName, String(cmt.message).slice(0, 400), replyText, repJson.id);
            logAgent('COMMUNITY', `💬 Tự trả lời bình luận của ${commenterName} (${ch.name})`, `"${String(cmt.message).slice(0, 60)}" → "${replyText.slice(0, 80)}"`);
            repliedCount++;
          } else {
            const repErr = repJson?.error?.message || `HTTP ${repRes.status}`;
            errors.push(`[${ch.name}] Trả lời ${commenterName}: ${repErr}`);
            logAgent('COMMUNITY', `❌ Lỗi trả lời bình luận (${ch.name})`, repErr, 'ERROR');
          }
        }
      } catch (e) {
        errors.push(`[${ch.name}] "${post.title}": ${e.message}`);
        logAgent('COMMUNITY', `❌ Lỗi quét bình luận (${ch.name})`, `${post.title}: ${e.message}`, 'ERROR');
      }
    }
  }

  if (force && repliedCount === 0 && errors.length === 0) {
    logAgent('COMMUNITY', `Quét bình luận ${checkedTargets} lượt đăng (${allChannels.length} Page)`, `Tìm thấy ${totalComments} bình luận — chưa có bình luận mới của khách cần trả lời.`);
  }

  return { replied: repliedCount, checked_posts: checkedTargets, total_comments: totalComments, errors };
}

// ==========================================
// 6C. #2 CLOSED-LOOP METRICS SYNC (KÉO LIKE / COMMENT / SHARE / REACH THẬT TỪ FACEBOOK)
// ==========================================
async function syncPostMetricsFromFacebook({ force = false } = {}) {
  const allChannels = getAllFacebookChannels();
  if (!allChannels.length) {
    if (force) throw new Error('Chưa kết nối Fanpage Facebook nào để kéo chỉ số tương tác.');
    return { skipped: true, synced: 0 };
  }
  const channelById = new Map(allChannels.map(c => [c.id, c]));
  const publishedPosts = db.prepare(`
    SELECT id, title, fb_post_id, fb_post_ids_json
    FROM fanpage_ai_posts
    WHERE status = 'PUBLISHED' AND fb_post_id != ''
    ORDER BY published_at DESC
    LIMIT 15
  `).all();
  if (!publishedPosts.length) return { synced: 0, errors: [] };

  let synced = 0;
  const errors = [];
  const updMetrics = db.prepare(`
    UPDATE fanpage_ai_posts
    SET fb_likes = ?, fb_comments = ?, fb_shares = ?, fb_reach = ?, engagement_score = ?, metrics_synced_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);

  for (const post of publishedPosts) {
    const map = parseJsonSafe(post.fb_post_ids_json, {});
    const targets = [];
    for (const [cid, info] of Object.entries(map || {})) {
      if (info && info.fb_post_id && channelById.has(cid)) {
        targets.push({ ch: channelById.get(cid), fbPostId: info.fb_post_id });
      }
    }
    if (!targets.length && post.fb_post_id) {
      targets.push({ ch: allChannels[0], fbPostId: post.fb_post_id });
    }

    let totalLikes = 0;
    let totalComments = 0;
    let totalShares = 0;
    let totalReach = 0;
    let okAny = false;

    for (const { ch, fbPostId } of targets) {
      try {
        const url = `https://graph.facebook.com/v20.0/${encodeURIComponent(fbPostId)}?fields=likes.summary(true),comments.summary(true),shares&access_token=${encodeURIComponent(ch.access_token)}`;
        const r = await fetch(url);
        const d = await r.json();
        if (!r.ok || d.error) {
          errors.push(`[${ch.name}] "${post.title}": ${d?.error?.message || `HTTP ${r.status}`}`);
          continue;
        }
        totalLikes += Number(d?.likes?.summary?.total_count || 0);
        totalComments += Number(d?.comments?.summary?.total_count || 0);
        totalShares += Number(d?.shares?.count || 0);
        okAny = true;

        // Kéo thêm reach (post_impressions_unique) nếu token có quyền read_insights (không bắt buộc)
        try {
          const insRes = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(fbPostId)}/insights?metric=post_impressions_unique&access_token=${encodeURIComponent(ch.access_token)}`);
          const insJson = await insRes.json();
          const val = insJson?.data?.[0]?.values?.[0]?.value;
          if (typeof val === 'number') totalReach += val;
        } catch (_) {}
      } catch (e) {
        errors.push(`[${ch.name}] "${post.title}": ${e.message}`);
      }
    }

    if (okAny) {
      const score = totalLikes * 1 + totalComments * 4 + totalShares * 5 + Math.round(totalReach / 50);
      updMetrics.run(totalLikes, totalComments, totalShares, totalReach, score, post.id);
      synced++;
    }
  }

  if (force || synced > 0) {
    logAgent('ANALYST', `📊 Cập nhật chỉ số tương tác thật (${synced} bài)`, errors.length ? `Lưu ý: ${errors[0]}` : 'Đã nạp vào vòng Closed-Loop để AI tự tối ưu tuyến bài');
  }
  return { synced, checked: publishedPosts.length, errors, pillar_stats: getPillarPerformanceStats() };
}

// ==========================================
// 6D. #5 TELEGRAM INTERACTIVE HITL (DUYỆT / ĐĂNG / TỪ CHỐI 1-CLICK NGAY TRÊN TELEGRAM)
// ==========================================
async function handleFanpageTelegramCallback(cb) {
  if (!cb || !cb.data) return;
  const tgCfg = telegramBot.getTelegramConfig();
  const allowedChatId = String(tgCfg.chatId || '').trim();
  if (!allowedChatId) return;
  const chatId = String(cb.message?.chat?.id || '');
  if (chatId !== allowedChatId) return;

  const m = String(cb.data).match(/^(fp_pub|fp_app|fp_rej):(.+)$/);
  if (!m) return;
  const [, action, postId] = m;
  const post = db.prepare('SELECT * FROM fanpage_ai_posts WHERE id = ?').get(postId);
  const actor = cb.from?.first_name ? `Telegram (${cb.from.first_name})` : 'Telegram Admin';

  let answerText = '';
  let statusLine = '';
  if (!post) {
    answerText = 'Không tìm thấy bài viết (có thể đã bị xóa).';
  } else if (action === 'fp_rej') {
    db.prepare("UPDATE fanpage_ai_posts SET status = 'REJECTED', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(post.id);
    logAgent('PUBLISHER', '❌ Từ chối bài từ Telegram', `${post.title} (${actor})`);
    answerText = 'Đã từ chối bài viết!';
    statusLine = `\n\n❌ <b>ĐÃ TỪ CHỐI</b> bởi ${actor}`;
  } else if (action === 'fp_app') {
    const sched = post.scheduled_at || getVnNow().toISOString().slice(0, 16);
    db.prepare("UPDATE fanpage_ai_posts SET status = 'APPROVED', scheduled_at = ?, approved_by = ?, fb_error = '', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(sched, actor, post.id);
    logAgent('PUBLISHER', '✅ Duyệt hẹn giờ từ Telegram', `${post.title} → ${sched} (${actor})`);
    answerText = `Đã duyệt hẹn đăng lúc ${sched.replace('T', ' ')}!`;
    statusLine = `\n\n✅ <b>ĐÃ DUYỆT HẸN ĐĂNG</b> lúc ${sched.replace('T', ' ')} (${actor})`;
  } else if (action === 'fp_pub') {
    db.prepare("UPDATE fanpage_ai_posts SET status = 'APPROVED', approved_by = ?, fb_error = '', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(actor, post.id);
    try {
      const pub = await publishPostToFacebook(post.id);
      answerText = `🚀 Đã đăng lên ${pub.published_pages || 1} Fanpage!`;
      statusLine = `\n\n🚀 <b>ĐÃ DUYỆT & ĐĂNG THÀNH CÔNG</b> lên ${pub.published_pages || 1}/${pub.total_pages || 1} Fanpage (${actor})`;
    } catch (pubErr) {
      answerText = `Lỗi đăng FB: ${pubErr.message.slice(0, 120)}`;
      statusLine = `\n\n⚠️ <b>ĐĂNG FB LỖI:</b> ${pubErr.message}`;
    }
  }

  await telegramBot.answerCallbackQuery(cb.id, answerText, { show_alert: false }).catch(() => {});

  if (statusLine && cb.message?.message_id) {
    const baseText = cb.message.text || `Bài: ${post?.title || postId}`;
    await telegramBot.editMessageText(allowedChatId, cb.message.message_id, `${baseText}${statusLine}`, {
      parse_mode: 'HTML'
    }).catch(() => {});
  }
}

telegramBot.registerCallbackHandler('fp_', handleFanpageTelegramCallback);

async function pollTelegramHitlCallbacks() {
  return telegramBot.pollOnce();
}

// ==========================================
// 7. QUY TRÌNH DURABLE WORKFLOW TRỌN GÓI:
//    ANALYZE -> COPYWRITE -> GUARDRAIL (tự sửa nếu <80đ) -> DESIGN -> WAITING_APPROVAL
// ==========================================
async function runFullAutopilotPipeline({ customTopic = '', generateImage = true, mediaType = 'IMAGE', pillarCode = '', targetChannelIds = [], createdBy = 'AI Autopilot', resumeRunId = null } = {}) {
  const cfg = getFanpageSettings();
  let runId = resumeRunId;
  let state = {};

  if (runId) {
    const existingRun = harness.getWorkflowRun(runId);
    if (existingRun) {
      state = existingRun.state || {};
      customTopic = customTopic || state.customTopic || '';
      pillarCode = pillarCode || state.pillarCode || '';
      if (state.generateImage !== undefined) generateImage = state.generateImage;
      mediaType = state.mediaType || mediaType;
      createdBy = existingRun.created_by || createdBy;
    } else {
      runId = null;
    }
  }
  if (!runId) {
    runId = harness.createWorkflowRun({
      workflowType: 'FANPAGE_POST',
      initialState: { customTopic, generateImage, mediaType, pillarCode },
      createdBy
    });
  }

  try {
    // BƯỚC 1: ANALYZE (bỏ qua nếu đã có checkpoint từ lần chạy trước)
    let chosenTopic = state.chosenTopic || String(customTopic || '').trim();
    let chosenAngle = state.chosenAngle || '';
    let demandInsight = state.demandInsight || '';
    let bestSlot = state.bestSlot || cfg.fanpage_ai_publish_hour || '10:30';

    if (!chosenTopic) {
      const analysis = await runDemandAnalysis();
      demandInsight = analysis.market_summary || '';
      const first = (analysis.topics || [])[0];
      if (first) {
        chosenTopic = first.title;
        chosenAngle = first.angle || '';
        if (first.best_time_slot && /^\d{2}:\d{2}$/.test(first.best_time_slot)) bestSlot = first.best_time_slot;
      }
      harness.checkpointWorkflowStep(runId, {
        step: 'ANALYZE',
        stepStatus: 'DONE',
        note: chosenTopic,
        statePatch: { chosenTopic, chosenAngle, demandInsight, bestSlot },
        nextStep: 'COPYWRITE'
      });
    } else if (!state.chosenTopic) {
      harness.checkpointWorkflowStep(runId, {
        step: 'ANALYZE',
        stepStatus: 'DONE',
        note: `Chủ đề chỉ định: ${chosenTopic}`,
        statePatch: { chosenTopic, chosenAngle, demandInsight, bestSlot },
        nextStep: 'COPYWRITE'
      });
    }

    // BƯỚC 2: COPYWRITE
    let draft = state.draft || null;
    if (!draft) {
      draft = await runCopywriter({ topic: chosenTopic, angle: chosenAngle, mediaType, demandInsight, pillarCode });
      harness.checkpointWorkflowStep(runId, {
        step: 'COPYWRITE',
        stepStatus: 'DONE',
        note: draft.title || chosenTopic,
        statePatch: { draft },
        nextStep: 'GUARDRAIL'
      });
    }

    // BƯỚC 3: #2 AI GUARDRAIL & TỰ SỬA NẾU ĐIỂM < 80
    let guardrail = state.guardrail || null;
    let revisionCount = Number(state.revisionCount) || 0;
    const footerCheckTarget = cfg.fanpage_ai_auto_first_comment !== '0' ? '' : (cfg.fanpage_ai_contact_footer || '');
    if (!guardrail) {
      guardrail = await harness.evaluatePostGuardrail({
        title: draft.title,
        content: draft.content,
        hashtags: draft.hashtags,
        contactFooter: footerCheckTarget,
        useAiReviewer: true
      });
      if (guardrail.verdict === 'REVISE' && guardrail.score < 80) {
        logAgent('AUTOPILOT', `AI Guardrail yêu cầu tự sửa (${guardrail.score}/100)`, guardrail.revision_hint || '');
        draft = await runCopywriter({
          topic: chosenTopic,
          angle: chosenAngle,
          mediaType,
          demandInsight,
          pillarCode: draft.content_pillar || pillarCode,
          revisionHint: guardrail.revision_hint
        });
        revisionCount++;
        guardrail = await harness.evaluatePostGuardrail({
          title: draft.title,
          content: draft.content,
          hashtags: draft.hashtags,
          contactFooter: footerCheckTarget,
          useAiReviewer: true
        });
      }
      logAgent('AUTOPILOT', `AI Guardrail chấm ${guardrail.score}/100`, revisionCount ? `Đã tự sửa ${revisionCount} vòng` : 'Đạt chuẩn ngay lần đầu');
      harness.checkpointWorkflowStep(runId, {
        step: 'GUARDRAIL',
        stepStatus: 'DONE',
        note: `${guardrail.score}/100${revisionCount ? ` (tự sửa ${revisionCount} vòng)` : ''}`,
        statePatch: { draft, guardrail, revisionCount },
        nextStep: 'DESIGN'
      });
    }

    // BƯỚC 4: DESIGN (tạo ảnh AI nếu bật)
    const postId = state.postId || `fp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    let mediaUrl = state.mediaUrl || '';
    let imageError = '';
    if (generateImage && draft.image_prompt && !mediaUrl) {
      try {
        mediaUrl = await runImageDesigner(draft.image_prompt, postId);
      } catch (imgErr) {
        imageError = imgErr.message;
        logAgent('DESIGNER', 'Tạo ảnh AI không thành công (vẫn giữ bài viết)', imgErr.message, 'ERROR');
      }
    }
    harness.checkpointWorkflowStep(runId, {
      step: 'DESIGN',
      stepStatus: imageError ? 'WARN' : 'DONE',
      note: mediaUrl ? 'Đã tạo ảnh' : (imageError ? 'Bỏ qua ảnh (Free Tier)' : 'Không tạo ảnh'),
      statePatch: { postId, mediaUrl },
      nextStep: 'WAITING_APPROVAL'
    });

    // BƯỚC 5: LƯU HÀNG CHỜ DUYỆT (HUMAN-IN-THE-LOOP)
    // Ưu tiên giờ vàng đăng sáng hôm sau theo cấu hình (mặc định 09:00); nếu hiện tại đã qua giờ đó (VD chiều 16:00) thì tự động hẹn sang sáng NGÀY HÔM SAU!
    const targetPublishHM = /^\d{2}:\d{2}$/.test(cfg.fanpage_ai_publish_hour || '') ? cfg.fanpage_ai_publish_hour : (bestSlot || '09:00');
    const scheduledAt = computeNextPublishSlot(targetPublishHM);
    const existingPost = db.prepare('SELECT id FROM fanpage_ai_posts WHERE id = ?').get(postId);
    if (!existingPost) {
      const normalizedTargets = Array.isArray(targetChannelIds) && targetChannelIds.length > 0
        ? targetChannelIds
        : getAllFacebookChannels().map(c => c.id);
      db.prepare(`
        INSERT INTO fanpage_ai_posts (
          id, title, topic, content, hashtags, media_type, media_suggestion, image_prompt, video_prompt,
          media_url, status, scheduled_at, ai_demand_insight, created_by,
          guardrail_score, guardrail_issues, revision_count, ai_original_content, workflow_run_id,
          content_pillar, first_comment, target_channel_ids
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        postId,
        draft.title || chosenTopic || 'Bài viết Fanpage AI',
        chosenTopic,
        draft.content || '',
        draft.hashtags || '',
        mediaUrl ? 'IMAGE' : (mediaType === 'VIDEO' ? 'VIDEO' : 'NONE'),
        draft.media_suggestion || '',
        draft.image_prompt || '',
        draft.video_prompt || '',
        mediaUrl,
        scheduledAt,
        demandInsight,
        createdBy,
        guardrail.score || 0,
        (guardrail.issues || []).join(' | '),
        revisionCount,
        draft.content || '',
        runId,
        draft.content_pillar || 'TIPS',
        draft.first_comment || '',
        JSON.stringify(normalizedTargets)
      );
    } else {
      // #5 Time-Travel Rewind: cập nhật lại bài viết đã có theo kết quả mới sau khi tua ngược
      db.prepare(`
        UPDATE fanpage_ai_posts
        SET title = ?, topic = ?, content = ?, hashtags = ?,
            media_type = CASE WHEN ? != '' THEN 'IMAGE' ELSE media_type END,
            media_suggestion = ?, image_prompt = ?, video_prompt = ?,
            media_url = CASE WHEN ? != '' THEN ? ELSE media_url END,
            status = 'PENDING_APPROVAL', ai_demand_insight = ?,
            guardrail_score = ?, guardrail_issues = ?, revision_count = ?,
            ai_original_content = ?, content_pillar = ?, first_comment = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        draft.title || chosenTopic || 'Bài viết Fanpage AI',
        chosenTopic,
        draft.content || '',
        draft.hashtags || '',
        mediaUrl,
        draft.media_suggestion || '',
        draft.image_prompt || '',
        draft.video_prompt || '',
        mediaUrl,
        mediaUrl,
        demandInsight,
        guardrail.score || 0,
        (guardrail.issues || []).join(' | '),
        revisionCount,
        draft.content || '',
        draft.content_pillar || 'TIPS',
        draft.first_comment || '',
        postId
      );
    }

    harness.checkpointWorkflowStep(runId, {
      step: 'WAITING_APPROVAL',
      stepStatus: 'DONE',
      note: `Bài ${postId} đã sẵn sàng chờ duyệt`,
      runStatus: 'WAITING_APPROVAL',
      postId
    });

    const created = db.prepare('SELECT * FROM fanpage_ai_posts WHERE id = ?').get(postId);
    logAgent('AUTOPILOT', 'Hoàn tất soạn bài chờ duyệt', `${created.title} (Guardrail ${guardrail.score}/100)`);
    const previewSnippet = String(created.content || '').slice(0, 260).replace(/</g, '&lt;').replace(/>/g, '&gt;');
    notifyFanpageTelegram(
      `📣 <b>NHÂN VIÊN AI ĐÃ SOẠN XONG BÀI FANPAGE CHỜ DUYỆT!</b>\n` +
      `📝 Tiêu đề: <b>${created.title}</b>\n` +
      `🛡️ AI Guardrail: <b>${guardrail.score}/100</b>${revisionCount ? ` (đã tự sửa ${revisionCount} vòng)` : ''}\n` +
      `🎨 Ảnh AI: ${mediaUrl ? '✅ Đã tạo xong' : '⚪ Chưa có ảnh'}\n` +
      `⏰ Hẹn tự đăng: <b>${scheduledAt.replace('T', ' ngày ').replace(/(\d{4})-(\d{2})-(\d{2})/, '$3/$2/$1')}</b>\n\n` +
      `<i>${previewSnippet}${String(created.content || '').length > 260 ? '...' : ''}</i>\n\n` +
      `👉 Bấm nút bên dưới để <b>Duyệt / Đăng ngay</b> trực tiếp trên Telegram!`,
      {
        reply_markup: {
          inline_keyboard: [
            [
              { text: '🚀 Duyệt & Đăng Ngay', callback_data: `fp_pub:${created.id}` },
              { text: '✅ Duyệt Hẹn Giờ', callback_data: `fp_app:${created.id}` }
            ],
            [
              { text: '❌ Từ Chối', callback_data: `fp_rej:${created.id}` }
            ]
          ]
        }
      }
    ).catch(() => {});

    return { post: created, image_error: imageError, guardrail, workflow_run_id: runId };
  } catch (err) {
    harness.checkpointWorkflowStep(runId, {
      step: 'ERROR',
      stepStatus: 'FAILED',
      note: err.message,
      runStatus: 'FAILED',
      errorMessage: err.message
    });
    throw err;
  }
}

// ==========================================
// 8. SCHEDULER TỰ VẬN HÀNH HÀNG NGÀY & TỰ ĐĂNG BÀI ĐÃ DUYỆT
// ==========================================
let fanpageSchedulerStarted = false;
function startFanpageAIScheduler() {
  if (fanpageSchedulerStarted) return;
  fanpageSchedulerStarted = true;

  const tick = async () => {
    try {
      const cfg = getFanpageSettings();
      const vnNow = getVnNow();
      const todayStr = vnNow.toISOString().slice(0, 10);
      const nowHM = vnNow.toISOString().slice(11, 16);
      const nowLocalIso = `${todayStr}T${nowHM}`;

      // 1. Tự động chạy đội ngũ AI soạn bài hàng ngày nếu đã bật Autopilot
      if (cfg.fanpage_ai_autopilot_enabled === '1') {
        const targetHM = /^\d{2}:\d{2}$/.test(cfg.fanpage_ai_daily_hour) ? cfg.fanpage_ai_daily_hour : '16:00';
        if (nowHM >= targetHM && cfg.fanpage_ai_last_run_date !== todayStr) {
          db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('fanpage_ai_last_run_date', todayStr);
          const count = Math.min(3, Math.max(1, parseInt(cfg.fanpage_ai_posts_per_day, 10) || 1));
          for (let i = 0; i < count; i++) {
            await runFullAutopilotPipeline({
              generateImage: cfg.fanpage_ai_auto_image === '1',
              createdBy: 'AI Autopilot Hàng Ngày'
            }).catch(e => logAgent('AUTOPILOT', 'Lỗi tự chạy hàng ngày', e.message, 'ERROR'));
          }
        }
      }

      // 2. Tự động đăng các bài ĐÃ DUYỆT (APPROVED) khi đến giờ hẹn
      const duePosts = db.prepare(`
        SELECT id FROM fanpage_ai_posts
        WHERE status = 'APPROVED'
          AND scheduled_at IS NOT NULL AND TRIM(scheduled_at) != ''
          AND scheduled_at <= ?
        ORDER BY scheduled_at ASC
        LIMIT 3
      `).all(nowLocalIso);

      for (const p of duePosts) {
        await publishPostToFacebook(p.id).catch(() => {});
      }

      // 2B. Tự động chạy bù Auto First-Comment cho các bài vừa đăng (48h gần nhất) chưa có First Comment
      if (cfg.fanpage_ai_auto_first_comment !== '0') {
        const ch = getFacebookChannel();
        if (ch && ch.access_token) {
          const missingFcPosts = db.prepare(`
            SELECT * FROM fanpage_ai_posts
            WHERE status = 'PUBLISHED'
              AND fb_post_id != ''
              AND (fb_first_comment_id IS NULL OR fb_first_comment_id = '')
              AND (fb_error IS NULL OR fb_error NOT LIKE 'First Comment%')
              AND published_at >= datetime('now', '-48 hours')
            ORDER BY published_at DESC
            LIMIT 3
          `).all();
          for (const mp of missingFcPosts) {
            const fcRes = await postFirstCommentToFacebook(mp, mp.fb_post_id, ch);
            if (fcRes.ok && fcRes.comment_id) {
              db.prepare("UPDATE fanpage_ai_posts SET first_comment = ?, fb_first_comment_id = ?, fb_error = '', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
                .run(fcRes.message, fcRes.comment_id, mp.id);
            } else if (fcRes.error) {
              db.prepare("UPDATE fanpage_ai_posts SET fb_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
                .run(`First Comment lỗi: ${fcRes.error}`, mp.id);
            }
          }
        }
      }

      // 3. Tự động quét & trả lời bình luận trên các bài đã đăng để tăng tương tác & đẩy view
      if (cfg.fanpage_ai_auto_reply_comments === '1') {
        await syncAndAutoReplyComments({ force: false }).catch(() => {});
      }

      // 4. #2 Closed-Loop: tự động kéo chỉ số Like/Comment/Share/Reach từ Facebook mỗi 30 phút (6 tick x 5 phút)
      schedulerTickCount++;
      if (schedulerTickCount === 1 || schedulerTickCount % 6 === 0) {
        await syncPostMetricsFromFacebook({ force: false }).catch(() => {});
      }
    } catch (err) {
      console.warn('⚠️ [Fanpage AI Scheduler]:', err.message);
    }
  };

  let schedulerTickCount = 0;
  const initTickTimer = setTimeout(tick, 20000);
  if (initTickTimer.unref) initTickTimer.unref();
  const mainTickTimer = setInterval(tick, 5 * 60 * 1000);
  if (mainTickTimer.unref) mainTickTimer.unref();
  // #5 Telegram Interactive HITL: dùng bộ điều phối Telegram thống nhất (hỗ trợ cả fp_* và CSKH AI)
  telegramBot.startPolling(6000);

  // Tự phục hồi Durable Workflow & Video đang chạy dở nếu server vừa restart
  const recoverTimer = setTimeout(async () => {
    try {
      const stuckRuns = db.prepare("SELECT id FROM ai_workflow_runs WHERE status = 'RUNNING' AND retry_count < 2 LIMIT 2").all();
      for (const r of stuckRuns) {
        db.prepare('UPDATE ai_workflow_runs SET retry_count = retry_count + 1 WHERE id = ?').run(r.id);
        logAgent('AUTOPILOT', 'Tự phục hồi Durable Workflow sau restart', r.id);
        await runFullAutopilotPipeline({ resumeRunId: r.id }).catch(() => {});
      }
      const stuckVids = db.prepare("SELECT id, video_interaction_id FROM fanpage_ai_posts WHERE video_status = 'GENERATING' AND video_interaction_id != '' LIMIT 3").all();
      for (const v of stuckVids) {
        pollVideoInteraction(v.id, v.video_interaction_id).catch(() => {});
      }
    } catch (_) {}
  }, 12000);
  if (recoverTimer.unref) recoverTimer.unref();
}

// ==========================================
// 9. API ROUTES (mounted at /api/fanpage-ai)
// ==========================================
router.get('/overview', (req, res) => {
  try {
    const cfg = getFanpageSettings();
    const fbPages = getAllFacebookChannels();
    const fb = fbPages[0] || getFacebookChannel();
    const statusFilter = req.query.status || 'ALL';
    const posts = statusFilter && statusFilter !== 'ALL'
      ? db.prepare('SELECT * FROM fanpage_ai_posts WHERE status = ? ORDER BY created_at DESC LIMIT 60').all(statusFilter)
      : db.prepare('SELECT * FROM fanpage_ai_posts ORDER BY created_at DESC LIMIT 60').all();
    const counts = db.prepare(`
      SELECT
        SUM(CASE WHEN status = 'PENDING_APPROVAL' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status = 'APPROVED' THEN 1 ELSE 0 END) AS approved,
        SUM(CASE WHEN status = 'PUBLISHED' THEN 1 ELSE 0 END) AS published,
        SUM(CASE WHEN status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected
      FROM fanpage_ai_posts
    `).get() || {};
    const logs = db.prepare('SELECT * FROM fanpage_ai_logs ORDER BY created_at DESC LIMIT 25').all();
    let lastAnalysis = null;
    try { if (cfg.fanpage_ai_last_analysis_json) lastAnalysis = JSON.parse(cfg.fanpage_ai_last_analysis_json); } catch (_) {}

    res.json({
      fb_connected: fbPages.length > 0,
      fb_page_name: fbPages.length > 1 ? `${fbPages.length} Fanpage (${fbPages.map(p => p.name).join(', ')})` : (fb?.name || ''),
      fb_pages: fbPages.map(p => ({ id: p.id, name: p.name, page_id: p.page_id })),
      config: {
        autopilot_enabled: cfg.fanpage_ai_autopilot_enabled === '1',
        daily_hour: cfg.fanpage_ai_daily_hour || '16:00',
        publish_hour: cfg.fanpage_ai_publish_hour || '09:00',
        posts_per_day: parseInt(cfg.fanpage_ai_posts_per_day, 10) || 1,
        auto_image: cfg.fanpage_ai_auto_image !== '0',
        auto_first_comment: cfg.fanpage_ai_auto_first_comment !== '0',
        auto_reply_comments: cfg.fanpage_ai_auto_reply_comments !== '0',
        brand_voice: cfg.fanpage_ai_brand_voice || '',
        contact_footer: cfg.fanpage_ai_contact_footer || ''
      },
      counts: {
        pending: Number(counts.pending) || 0,
        approved: Number(counts.approved) || 0,
        published: Number(counts.published) || 0,
        rejected: Number(counts.rejected) || 0
      },
      last_analysis: lastAnalysis,
      posts,
      logs,
      memory_rules: db.prepare("SELECT * FROM ai_memory_rules WHERE scope IN ('FANPAGE', 'GLOBAL') ORDER BY is_active DESC, created_at DESC LIMIT 30").all(),
      workflow_runs: harness.listRecentWorkflowRuns(10),
      pillar_stats: getPillarPerformanceStats(),
      telegram_hitl_enabled: !!(cfg.telegram_bot_token && cfg.telegram_chat_id),
      wordpress: (() => {
        const w = wordpress.getWordPressConfig();
        return {
          enabled: w.enabled,
          site_url: w.site_url,
          username: w.username,
          has_app_password: !!w.app_password,
          default_category_id: w.default_category_id,
          default_status: w.default_status,
          categories: w.categories || []
        };
      })()
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/config', requireRole('ADMIN'), (req, res) => {
  try {
    const b = req.body || {};
    const up = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    db.transaction(() => {
      if (b.autopilot_enabled !== undefined) up.run('fanpage_ai_autopilot_enabled', b.autopilot_enabled ? '1' : '0');
      if (b.daily_hour && /^\d{2}:\d{2}$/.test(b.daily_hour)) up.run('fanpage_ai_daily_hour', b.daily_hour);
      if (b.publish_hour && /^\d{2}:\d{2}$/.test(b.publish_hour)) up.run('fanpage_ai_publish_hour', b.publish_hour);
      if (b.posts_per_day !== undefined) up.run('fanpage_ai_posts_per_day', String(Math.min(3, Math.max(1, parseInt(b.posts_per_day, 10) || 1))));
      if (b.auto_image !== undefined) up.run('fanpage_ai_auto_image', b.auto_image ? '1' : '0');
      if (b.auto_first_comment !== undefined) up.run('fanpage_ai_auto_first_comment', b.auto_first_comment ? '1' : '0');
      if (b.auto_reply_comments !== undefined) up.run('fanpage_ai_auto_reply_comments', b.auto_reply_comments ? '1' : '0');
      if (b.brand_voice !== undefined) up.run('fanpage_ai_brand_voice', String(b.brand_voice || '').trim());
      if (b.contact_footer !== undefined) up.run('fanpage_ai_contact_footer', String(b.contact_footer || '').trim());
    })();
    if (b.wp_enabled !== undefined || b.wp_site_url !== undefined || b.wp_username !== undefined || b.wp_app_password !== undefined || b.wp_default_category_id !== undefined || b.wp_default_status !== undefined) {
      wordpress.saveWordPressConfig({
        enabled: b.wp_enabled,
        site_url: b.wp_site_url,
        username: b.wp_username,
        app_password: b.wp_app_password,
        default_category_id: b.wp_default_category_id,
        default_status: b.wp_default_status
      });
    }
    logAgent('AUTOPILOT', 'Cập nhật cấu hình vận hành AI', `Tự chạy: ${b.autopilot_enabled ? 'BẬT' : 'TẮT'}`);
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/analyze-demand', async (req, res) => {
  try {
    const analysis = await runDemandAnalysis();
    res.json({ success: true, analysis });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/generate-post', async (req, res) => {
  try {
    const { topic, generate_image = true, media_type = 'IMAGE', pillar_code = '', target_channel_ids = [], async: runAsync = false } = req.body || {};
    const actor = req.user?.full_name || req.user?.username || 'Admin';
    const createdBy = `AI Team (yêu cầu bởi ${actor})`;
    const opts = {
      customTopic: topic || '',
      generateImage: !!generate_image,
      mediaType: media_type,
      pillarCode: pillar_code || '',
      targetChannelIds: Array.isArray(target_channel_ids) ? target_channel_ids : [],
      createdBy
    };

    if (runAsync) {
      // Chạy nền ngay lập tức để tránh lỗi 504 Gateway Timeout của Nginx khi Gemini + tạo ảnh mất > 60 giây
      const runId = harness.createWorkflowRun('FANPAGE_POST', {
        customTopic: opts.customTopic,
        generateImage: opts.generateImage,
        mediaType: opts.mediaType,
        pillarCode: opts.pillarCode
      }, createdBy);
      runFullAutopilotPipeline({ ...opts, resumeRunId: runId }).catch(err => {
        logAgent('AUTOPILOT', 'Lỗi soạn bài chạy nền', err.message, 'ERROR');
      });
      return res.status(202).json({ success: true, async: true, workflow_run_id: runId });
    }

    const result = await runFullAutopilotPipeline(opts);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/posts/:id', (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM fanpage_ai_posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    const { title, content, hashtags, first_comment, media_suggestion, image_prompt, video_prompt, scheduled_at, target_channel_ids, wp_category_id } = req.body || {};
    const nextTargets = Array.isArray(target_channel_ids)
      ? JSON.stringify(target_channel_ids)
      : (post.target_channel_ids || '[]');
    const nextWpCat = wp_category_id !== undefined ? String(wp_category_id || '').trim() : (post.wp_category_id || '');
    db.prepare(`
      UPDATE fanpage_ai_posts
      SET title = ?, content = ?, hashtags = ?, first_comment = ?, media_suggestion = ?, image_prompt = ?, video_prompt = ?, scheduled_at = ?, target_channel_ids = ?, wp_category_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      title !== undefined ? String(title).trim() : post.title,
      content !== undefined ? String(content) : post.content,
      hashtags !== undefined ? String(hashtags) : post.hashtags,
      first_comment !== undefined ? String(first_comment) : (post.first_comment || ''),
      media_suggestion !== undefined ? String(media_suggestion) : (post.media_suggestion || ''),
      image_prompt !== undefined ? String(image_prompt) : post.image_prompt,
      video_prompt !== undefined ? String(video_prompt) : post.video_prompt,
      scheduled_at !== undefined ? String(scheduled_at) : post.scheduled_at,
      nextTargets,
      nextWpCat,
      post.id
    );
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/posts/:id/regenerate-image', async (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM fanpage_ai_posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    const prompt = String(req.body?.image_prompt || post.image_prompt || post.title).trim();
    const url = await runImageDesigner(prompt, post.id);
    db.prepare("UPDATE fanpage_ai_posts SET media_url = ?, media_type = 'IMAGE', image_prompt = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(url, prompt, post.id);
    res.json({ success: true, media_url: url });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/posts/:id/generate-video', async (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM fanpage_ai_posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    const prompt = String(req.body?.video_prompt || post.video_prompt || post.title).trim();
    const aspect = req.body?.aspect_ratio || '16:9';
    const dur = Number(req.body?.duration_seconds) || 8;
    db.prepare('UPDATE fanpage_ai_posts SET video_prompt = ? WHERE id = ?').run(prompt, post.id);
    const result = await startVideoGenerationForPost(post.id, prompt, aspect, dur);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Tải ảnh / video thật từ máy tính gắn vào bài viết (streaming trực tiếp ra đĩa, hỗ trợ tới 200MB không tốn RAM)
router.post('/posts/:id/upload-media', (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM fanpage_ai_posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Không tìm thấy bài viết' });

    const rawName = decodeURIComponent(req.headers['x-file-name'] || 'media.png');
    const ext = path.extname(rawName).toLowerCase();
    const isVideo = ['.mp4', '.mov', '.webm', '.m4v'].includes(ext);
    const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
    if (!isImage && !isVideo) {
      return res.status(400).json({ error: 'Chỉ hỗ trợ ảnh (PNG/JPG/WEBP) hoặc video (MP4/MOV/WEBM)' });
    }

    const MAX_BYTES = 200 * 1024 * 1024; // 200MB
    const fileName = `${isVideo ? 'vid' : 'img'}_${post.id}_${Date.now()}${ext}`;
    const fullPath = path.join(MEDIA_DIR, fileName);
    let totalBytes = 0;
    let aborted = false;
    const out = fs.createWriteStream(fullPath);

    req.on('data', chunk => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BYTES) {
        aborted = true;
        out.destroy();
        fs.unlink(fullPath, () => {});
        if (!res.headersSent) res.status(413).json({ error: 'File vượt quá giới hạn 200MB. Vui lòng nén nhẹ video trước khi tải lên!' });
        req.destroy();
      }
    });

    req.pipe(out);

    out.on('finish', async () => {
      if (aborted || res.headersSent) return;
      if (totalBytes < 100) {
        fs.unlink(fullPath, () => {});
        return res.status(400).json({ error: 'File tải lên bị rỗng hoặc không hợp lệ.' });
      }
      const mimeMap = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.m4v': 'video/mp4' };
      const mimeType = mimeMap[ext] || 'application/octet-stream';

      let finalUrl = `/uploads/fanpage/${fileName}`;
      let storage = 'LOCAL';

      // Nếu đã cấu hình Google Drive -> tự động đẩy lên Google Drive và xóa file tạm trên server
      if (gdrive.getGDriveConfig().is_configured) {
        try {
          const buf = fs.readFileSync(fullPath);
          const drv = await gdrive.uploadBufferToGoogleDrive({ buffer: buf, fileName: rawName, mimeType });
          if (drv && (drv.view_url || drv.direct_url)) {
            finalUrl = isVideo ? drv.view_url : (drv.thumbnail_url || drv.view_url);
            storage = 'GOOGLE_DRIVE';
            fs.unlink(fullPath, () => {});
          }
        } catch (drvErr) {
          fs.unlink(fullPath, () => {});
          return res.status(502).json({ error: 'Lỗi đẩy file lên Google Drive: ' + drvErr.message });
        }
      }

      if (isVideo) {
        db.prepare("UPDATE fanpage_ai_posts SET video_url = ?, media_type = 'VIDEO', video_status = 'READY', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
          .run(finalUrl, post.id);
      } else {
        db.prepare("UPDATE fanpage_ai_posts SET media_url = ?, media_type = 'IMAGE', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
          .run(finalUrl, post.id);
      }
      logAgent('DESIGNER', `Đính kèm ${isVideo ? 'video' : 'ảnh'} (${storage === 'GOOGLE_DRIVE' ? 'Google Drive' : 'Server'})`, `${rawName} (${(totalBytes / 1024 / 1024).toFixed(1)} MB)`);
      res.json({ success: true, url: finalUrl, media_type: isVideo ? 'VIDEO' : 'IMAGE', size: totalBytes, storage });
    });

    out.on('error', err => {
      fs.unlink(fullPath, () => {});
      if (!res.headersSent) res.status(500).json({ error: 'Lỗi lưu file: ' + err.message });
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Gắn trực tiếp link Google Drive (ảnh hoặc video) vào bài viết — không cần upload qua server!
router.post('/posts/:id/attach-link', async (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM fanpage_ai_posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    const rawUrl = String(req.body?.url || '').trim();
    if (!/^https?:\/\//i.test(rawUrl)) {
      return res.status(400).json({ error: 'Vui lòng dán đường dẫn hợp lệ (bắt đầu bằng https://)' });
    }
    await assertSafePublicUrlAsync(rawUrl);
    const mediaType = String(req.body?.media_type || '').toUpperCase() === 'VIDEO' ? 'VIDEO' : 'IMAGE';
    const driveId = gdrive.extractDriveFileId(rawUrl);
    const finalUrl = driveId
      ? (mediaType === 'VIDEO' ? gdrive.buildDriveLinks(driveId).view_url : gdrive.buildDriveLinks(driveId).thumbnail_url)
      : rawUrl;

    if (mediaType === 'VIDEO') {
      db.prepare("UPDATE fanpage_ai_posts SET video_url = ?, media_type = 'VIDEO', video_status = 'READY', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .run(finalUrl, post.id);
    } else {
      db.prepare("UPDATE fanpage_ai_posts SET media_url = ?, media_type = 'IMAGE', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .run(finalUrl, post.id);
    }
    logAgent('DESIGNER', `Gắn link ${mediaType === 'VIDEO' ? 'video' : 'ảnh'} Google Drive`, finalUrl);
    res.json({ success: true, url: finalUrl, media_type: mediaType });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/posts/:id/approve', async (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM fanpage_ai_posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Không tìm thấy bài viết' });
    const actor = req.user?.full_name || req.user?.username || 'Admin';
    const publishNow = !!req.body?.publish_now;
    const sched = req.body?.scheduled_at || post.scheduled_at || getVnNow().toISOString().slice(0, 16);
    const nextTargets = Array.isArray(req.body?.target_channel_ids)
      ? JSON.stringify(req.body.target_channel_ids)
      : (post.target_channel_ids || '[]');
    const nextWpCat = req.body?.wp_category_id !== undefined
      ? String(req.body.wp_category_id || '').trim()
      : (post.wp_category_id || '');

    db.prepare("UPDATE fanpage_ai_posts SET status = 'APPROVED', scheduled_at = ?, target_channel_ids = ?, wp_category_id = ?, approved_by = ?, fb_error = '', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(sched, nextTargets, nextWpCat, actor, post.id);
    logAgent('PUBLISHER', publishNow ? 'Duyệt & đăng ngay' : 'Duyệt & lên lịch tự đăng', `${post.title} (${actor})`);

    // #4 Self-Learning: nếu người vận hành có chỉnh sửa bài viết so với bản AI gốc -> tự học quy tắc mới!
    if (post.ai_original_content && post.content && post.ai_original_content.trim() !== post.content.trim()) {
      harness.learnFromHumanEdit({
        originalContent: post.ai_original_content,
        editedContent: post.content,
        scope: 'FANPAGE'
      }).then(learned => {
        if (learned && !learned.duplicate) {
          logAgent('AUTOPILOT', '🧠 AI tự học quy tắc mới từ chỉnh sửa của bạn', learned.rule_text);
        }
      }).catch(() => {});
    }

    if (post.workflow_run_id) {
      harness.checkpointWorkflowStep(post.workflow_run_id, {
        step: 'APPROVAL',
        stepStatus: 'DONE',
        note: `Đã duyệt bởi ${actor}`,
        nextStep: publishNow ? 'PUBLISH' : 'SCHEDULED'
      });
    }

    if (publishNow) {
      const pub = await publishPostToFacebook(post.id);
      if (post.workflow_run_id) {
        harness.checkpointWorkflowStep(post.workflow_run_id, {
          step: 'PUBLISH',
          stepStatus: 'DONE',
          note: `FB Post ID: ${pub.fb_post_id || ''}`,
          runStatus: 'COMPLETED'
        });
      }
      return res.json({ success: true, published: true, ...pub });
    }
    res.json({ success: true, published: false, scheduled_at: sched });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// #4 API Quản lý Bộ Nhớ Quy Tắc AI (Self-Learning Memory)
router.post('/memory', (req, res) => {
  try {
    const out = harness.addMemoryRule({
      rule_text: req.body?.rule_text,
      scope: req.body?.scope || 'FANPAGE',
      source: 'MANUAL'
    });
    logAgent('AUTOPILOT', 'Thêm quy tắc vào Bộ nhớ AI', out.rule_text || '');
    res.json({ success: true, ...out });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.put('/memory/:id', (req, res) => {
  try {
    harness.toggleMemoryRule(req.params.id, !!req.body?.is_active);
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/memory/:id', (req, res) => {
  try {
    harness.deleteMemoryRule(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// #1 API Replay / Chạy tiếp Durable Workflow từ checkpoint gần nhất
router.post('/workflows/:runId/replay', async (req, res) => {
  try {
    const run = harness.getWorkflowRun(req.params.runId);
    if (!run) return res.status(404).json({ error: 'Không tìm thấy phiên workflow' });
    db.prepare("UPDATE ai_workflow_runs SET status = 'RUNNING', retry_count = retry_count + 1, error_message = '' WHERE id = ?").run(run.id);
    if (req.body?.async) {
      runFullAutopilotPipeline({ resumeRunId: run.id }).catch(err => logAgent('AUTOPILOT', 'Lỗi replay chạy nền', err.message, 'ERROR'));
      return res.status(202).json({ success: true, async: true, workflow_run_id: run.id });
    }
    const result = await runFullAutopilotPipeline({ resumeRunId: run.id });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// #5 API Time-Travel Rewind: tua ngược workflow về bước bất kỳ (ANALYZE / COPYWRITE / GUARDRAIL / DESIGN) và chạy tiếp
router.post('/workflows/:runId/rewind', async (req, res) => {
  try {
    const step = String(req.body?.step || 'COPYWRITE').toUpperCase();
    const overrides = {};
    if (req.body?.topic) overrides.customTopic = String(req.body.topic).trim();
    if (req.body?.pillar_code) overrides.pillarCode = String(req.body.pillar_code).trim();
    const rewound = harness.rewindWorkflowToStep(req.params.runId, step, overrides);
    logAgent('AUTOPILOT', `⏪ Time-Travel tua ngược về bước ${step}`, rewound.id);
    if (req.body?.async) {
      runFullAutopilotPipeline({ resumeRunId: rewound.id }).catch(err => logAgent('AUTOPILOT', 'Lỗi rewind chạy nền', err.message, 'ERROR'));
      return res.status(202).json({ success: true, async: true, rewound_to: step, workflow_run_id: rewound.id });
    }
    const result = await runFullAutopilotPipeline({ resumeRunId: rewound.id });
    res.json({ success: true, rewound_to: step, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// #2 API Closed-Loop: kéo chỉ số Like/Comment/Share/Reach thật từ Facebook ngay lập tức
router.post('/metrics/sync', async (req, res) => {
  try {
    const out = await syncPostMetricsFromFacebook({ force: true });
    res.json({ success: true, ...out });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/posts/:id/reject', (req, res) => {
  try {
    db.prepare("UPDATE fanpage_ai_posts SET status = 'REJECTED', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/posts/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM fanpage_ai_posts WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Thả bình luận đầu tiên thủ công / chạy bù cho bài đã đăng (hỗ trợ đa Fanpage)
router.post('/posts/:id/first-comment', async (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM fanpage_ai_posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Không tìm thấy bài viết.' });
    if (!post.fb_post_id) return res.status(400).json({ error: 'Bài viết chưa có Facebook Post ID (chưa đăng lên Fanpage).' });

    const allChannels = getAllFacebookChannels();
    if (!allChannels.length) return res.status(400).json({ error: 'Chưa kết nối Fanpage Facebook nào (thiếu Access Token).' });
    const channelById = new Map(allChannels.map(c => [c.id, c]));
    const customMsg = String(req.body?.first_comment || '').trim();
    const resultsMap = parseJsonSafe(post.fb_post_ids_json, {});

    const targets = [];
    for (const [cid, info] of Object.entries(resultsMap || {})) {
      if (info && info.fb_post_id && !info.fb_first_comment_id && channelById.has(cid)) {
        targets.push({ cid, ch: channelById.get(cid), fbPostId: info.fb_post_id });
      }
    }
    if (!targets.length && post.fb_post_id && !post.fb_first_comment_id) {
      targets.push({ cid: allChannels[0].id, ch: allChannels[0], fbPostId: post.fb_post_id });
    }
    if (!targets.length) {
      return res.json({ success: true, fb_first_comment_id: post.fb_first_comment_id, already_done: true });
    }

    let firstSuccessId = post.fb_first_comment_id || '';
    let savedMsg = customMsg || post.first_comment || '';
    const errs = [];
    for (const t of targets) {
      const out = await postFirstCommentToFacebook(post, t.fbPostId, t.ch, customMsg);
      if (out.ok) {
        if (!firstSuccessId) firstSuccessId = out.comment_id;
        if (out.message) savedMsg = out.message;
        resultsMap[t.cid] = { ...(resultsMap[t.cid] || {}), page_id: t.ch.page_id, page_name: t.ch.name, fb_post_id: t.fbPostId, fb_first_comment_id: out.comment_id, error: '' };
      } else if (out.error) {
        errs.push(`${t.ch.name}: ${out.error}`);
      }
    }
    if (!firstSuccessId && errs.length) return res.status(400).json({ error: errs.join(' | ') });

    db.prepare("UPDATE fanpage_ai_posts SET first_comment = ?, fb_first_comment_id = ?, fb_post_ids_json = ?, fb_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(savedMsg, firstSuccessId, JSON.stringify(resultsMap), errs.join(' | '), post.id);
    res.json({ success: true, fb_first_comment_id: firstSuccessId, first_comment: savedMsg, warnings: errs });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Kiểm tra kết nối WordPress & lấy danh sách chuyên mục
router.post('/wordpress/test', async (req, res) => {
  try {
    const out = await wordpress.testWordPressConnection({
      site_url: req.body?.wp_site_url,
      username: req.body?.wp_username,
      app_password: req.body?.wp_app_password
    });
    res.json({ success: true, ...out });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Đăng bài thủ công / chạy bù lên Website WordPress
router.post('/posts/:id/publish-wordpress', async (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM fanpage_ai_posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Không tìm thấy bài viết.' });
    const overrideCat = req.body?.wp_category_id !== undefined ? String(req.body.wp_category_id || '').trim() : (post.wp_category_id || '');
    const wpRes = await wordpress.publishPostToWordPress(post, overrideCat);
    db.prepare('UPDATE fanpage_ai_posts SET wp_post_id = ?, wp_post_url = ?, wp_category_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(wpRes.wp_post_id, wpRes.wp_post_url, overrideCat, post.id);
    logAgent('PUBLISHER', '🌐 Đã đăng bài chuẩn SEO lên Website WordPress', `${post.title} → ${wpRes.wp_post_url}`);
    res.json({ success: true, ...wpRes });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Quét & tự động trả lời bình luận mới trên các bài đã đăng Fanpage
router.post('/comments/auto-reply', async (req, res) => {
  try {
    const out = await syncAndAutoReplyComments({ force: true });
    res.json({ success: true, ...out });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = {
  router,
  startFanpageAIScheduler,
  gatherRealBusinessDemandData,
  getFanpageSettings,
  pickNextContentPillar,
  getPillarPerformanceStats,
  syncPostMetricsFromFacebook,
  CONTENT_PILLARS
};
