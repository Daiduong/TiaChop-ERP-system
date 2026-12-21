// server/middleware.js - Gzip Compression (zero-dep), Security Headers, Rate Limiter, Health Check & Log Pruning
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const dns = require('dns');
const net = require('net');

const COMPRESSIBLE_RE = /^(text\/|application\/json|application\/javascript|application\/xml|image\/svg\+xml)/i;

// 1. Nén Gzip an toàn qua res.send (không can thiệp stream sendFile/writeHead -> tương thích 100% với Nginx)
function gzipCompression(minBytes = 1024) {
  return (req, res, next) => {
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (!/\bgzip\b/i.test(acceptEnc) || req.method === 'HEAD') return next();

    const origSend = res.send.bind(res);
    res.send = (body) => {
      try {
        if (
          res.headersSent ||
          res.getHeader('Content-Encoding') ||
          body === undefined ||
          body === null
        ) {
          return origSend(body);
        }
        const ct = String(res.getHeader('Content-Type') || '');
        if (ct && !COMPRESSIBLE_RE.test(ct)) return origSend(body);

        const buf = Buffer.isBuffer(body)
          ? body
          : (typeof body === 'string' ? Buffer.from(body, 'utf8') : null);
        if (!buf || buf.length < minBytes) return origSend(body);

        const compressed = zlib.gzipSync(buf, { level: 6 });
        if (compressed.length >= buf.length) return origSend(body);

        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.removeHeader('Content-Length');
        return origSend(compressed);
      } catch (_) {
        return origSend(body);
      }
    };
    next();
  };
}

// 2. HTTP Security Headers chuẩn production (thay thế helmet nhẹ nhàng)
function securityHeaders() {
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

// 3. Rate Limiter theo IP chống brute-force đăng nhập (tự dọn bộ nhớ định kỳ)
function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 15, message = 'Quá nhiều yêu cầu. Vui lòng thử lại sau ít phút.' } = {}) {
  const hits = new Map();
  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, rec] of hits.entries()) {
      if (rec.resetAt <= now) hits.delete(key);
    }
  }, Math.min(windowMs, 5 * 60 * 1000));
  if (cleanup.unref) cleanup.unref();

  return (req, res, next) => {
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    const now = Date.now();
    let rec = hits.get(ip);
    if (!rec || rec.resetAt <= now) {
      rec = { count: 0, resetAt: now + windowMs };
      hits.set(ip, rec);
    }
    rec.count += 1;
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - rec.count)));
    if (rec.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((rec.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({ error: message, retry_after_sec: retryAfterSec });
    }
    next();
  };
}

// 4. Health Check API (/api/health) cho giám sát VPS / Uptime
function healthCheckHandler(db) {
  return (req, res) => {
    let dbOk = false;
    let dbSizeMb = 0;
    try {
      db.prepare('SELECT 1').get();
      dbOk = true;
      const dbPath = path.join(__dirname, '..', 'data', 'tiachop_erp.db');
      if (fs.existsSync(dbPath)) {
        dbSizeMb = Math.round((fs.statSync(dbPath).size / (1024 * 1024)) * 100) / 100;
      }
    } catch (_) {}

    const mem = process.memoryUsage();
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      uptime_sec: Math.round(process.uptime()),
      memory_rss_mb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      memory_heap_mb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      db_ok: dbOk,
      db_size_mb: dbSizeMb,
      timestamp: new Date().toISOString()
    });
  };
}

// 5. Tự dọn log AI cũ (>90 ngày) giữ SQLite luôn gọn nhẹ trên VPS
function pruneOldLogs(db, retainDays = 90) {
  let deleted = 0;
  try {
    const r1 = db.prepare(`DELETE FROM fanpage_ai_logs WHERE created_at < datetime('now', ?)`).run(`-${retainDays} days`);
    deleted += r1.changes || 0;
  } catch (_) {}
  try {
    const r2 = db.prepare(`DELETE FROM ai_workflow_runs WHERE status IN ('COMPLETED', 'FAILED') AND updated_at < datetime('now', ?)`).run(`-${retainDays} days`);
    deleted += r2.changes || 0;
  } catch (_) {}
  return deleted;
}

function isPrivateIpAddress(ip) {
  let clean = String(ip || '').trim().toLowerCase();
  if (!clean) return true;
  if (clean.startsWith('::ffff:')) clean = clean.slice(7);
  if (clean === '::1' || clean === '::' || clean === '0.0.0.0') return true;
  if (net.isIPv6(clean)) {
    return clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80') || clean === '::1';
  }
  if (!net.isIPv4(clean)) return true;
  const parts = clean.split('.').map(Number);
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

// Chống SSRF đầy đủ: chỉ cho HTTP/HTTPS, chặn hostname nội bộ, IPv4/IPv6 riêng tư, IP dạng số/hex & DNS phân giải về IP nội bộ
async function assertSafePublicUrlAsync(rawUrl) {
  const parsed = new URL(String(rawUrl || '').trim());
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Chỉ hỗ trợ URL HTTP/HTTPS');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Không được phép truy cập địa chỉ nội bộ (SSRF protection)');
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    throw new Error('Không cho phép địa chỉ IP dạng số/hex (SSRF protection)');
  }
  if (net.isIP(host)) {
    if (isPrivateIpAddress(host)) throw new Error('Không được phép truy cập IP nội bộ (SSRF protection)');
    return parsed.toString();
  }
  try {
    const records = await dns.promises.lookup(host, { all: true });
    if (!records || !records.length || records.some(r => isPrivateIpAddress(r.address))) {
      throw new Error('Tên miền trỏ về IP nội bộ (SSRF protection)');
    }
  } catch (err) {
    if (/SSRF protection/.test(err.message)) throw err;
    throw new Error('Không phân giải được tên miền URL');
  }
  return parsed.toString();
}

module.exports = {
  gzipCompression,
  securityHeaders,
  createRateLimiter,
  healthCheckHandler,
  pruneOldLogs,
  isPrivateIpAddress,
  assertSafePublicUrlAsync
};
