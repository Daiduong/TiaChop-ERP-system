// server/middleware.js - Gzip Compression (zero-dep), Security Headers, Rate Limiter, Health Check & Log Pruning
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const COMPRESSIBLE_RE = /^(text\/|application\/json|application\/javascript|application\/xml|image\/svg\+xml)/i;

// 1. Nén Gzip an toàn (giảm 75-80% dung lượng JSON/HTML/JS/CSS, không can thiệp stream đã gửi header)
function gzipCompression(minBytes = 1024) {
  return (req, res, next) => {
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (!/\bgzip\b/i.test(acceptEnc) || req.method === 'HEAD') return next();

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    const origWriteHead = res.writeHead.bind(res);
    const chunks = [];
    let bypassed = false;
    let savedHeadArgs = null;

    const shouldBypass = () => {
      if (res.headersSent || res.statusCode === 204 || res.statusCode === 304) return true;
      if (res.getHeader('Content-Encoding')) return true;
      const ct = String(res.getHeader('Content-Type') || '');
      if (ct && !COMPRESSIBLE_RE.test(ct)) return true;
      return false;
    };

    res.writeHead = (...args) => {
      if (bypassed || shouldBypass()) {
        bypassed = true;
        return origWriteHead(...args);
      }
      savedHeadArgs = args;
      return res;
    };

    const flushSavedHead = () => {
      if (savedHeadArgs && !res.headersSent) {
        const a = savedHeadArgs;
        savedHeadArgs = null;
        origWriteHead(...a);
      }
    };

    res.write = (chunk, encoding, cb) => {
      if (bypassed) return origWrite(chunk, encoding, cb);
      if (shouldBypass()) {
        bypassed = true;
        flushSavedHead();
        return origWrite(chunk, encoding, cb);
      }
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8'));
      }
      if (typeof encoding === 'function') encoding();
      else if (typeof cb === 'function') cb();
      return true;
    };

    res.end = (chunk, encoding, cb) => {
      if (typeof chunk === 'function') { cb = chunk; chunk = null; encoding = null; }
      else if (typeof encoding === 'function') { cb = encoding; encoding = null; }

      if (bypassed || shouldBypass()) {
        bypassed = true;
        flushSavedHead();
        return origEnd(chunk, encoding, cb);
      }
      if (chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8'));
      }
      const body = Buffer.concat(chunks);
      const ct = String(res.getHeader('Content-Type') || '');
      if (body.length < minBytes || (ct && !COMPRESSIBLE_RE.test(ct))) {
        flushSavedHead();
        return origEnd(body, null, cb);
      }

      zlib.gzip(body, { level: 6 }, (err, compressed) => {
        if (res.writableEnded) return;
        if (err || compressed.length >= body.length || res.headersSent) {
          flushSavedHead();
          return origEnd(body, null, cb);
        }
        try {
          res.removeHeader('Content-Length');
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Length', compressed.length);
          flushSavedHead();
          origEnd(compressed, null, cb);
        } catch (_) {
          if (!res.writableEnded) origEnd(body, null, cb);
        }
      });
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

module.exports = {
  gzipCompression,
  securityHeaders,
  createRateLimiter,
  healthCheckHandler,
  pruneOldLogs
};
