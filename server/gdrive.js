// server/gdrive.js - Tự động upload file lên Google Drive (không lưu tốn ổ cứng server)
// Hỗ trợ 2 chế độ:
//   1. Google Drive API v3 (Service Account JSON + Folder ID) — Resumable Upload hỗ trợ file lớn (video/PDF), ZERO npm dependency!
//   2. Google Apps Script Web App URL (tùy chọn nhanh cho Google Drive cá nhân)
const crypto = require('crypto');
const { db } = require('./db');
const { decryptSecret } = require('./crypto_vault');

(function initGDriveSettings() {
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  ins.run('gdrive_enabled', '0');
  ins.run('gdrive_folder_id', '');
  ins.run('gdrive_service_account_json', '');
  ins.run('gdrive_apps_script_url', '');
})();

let tokenCache = { token: '', expiresAt: 0, clientEmail: '' };

function getGDriveConfig() {
  const rows = db.prepare(`
    SELECT key, value FROM settings
    WHERE key IN ('gdrive_enabled', 'gdrive_folder_id', 'gdrive_service_account_json', 'gdrive_apps_script_url')
  `).all();
  const cfg = {
    gdrive_enabled: '0',
    gdrive_folder_id: '',
    gdrive_service_account_json: '',
    gdrive_apps_script_url: ''
  };
  rows.forEach(r => {
    if (r.value !== null && r.value !== undefined) {
      cfg[r.key] = r.key === 'gdrive_service_account_json' ? decryptSecret(r.value) : r.value;
    }
  });
  return {
    enabled: cfg.gdrive_enabled === '1',
    folder_id: String(cfg.gdrive_folder_id || '').trim(),
    service_account_json: String(cfg.gdrive_service_account_json || '').trim(),
    apps_script_url: String(cfg.gdrive_apps_script_url || '').trim(),
    is_configured: cfg.gdrive_enabled === '1' && (!!String(cfg.gdrive_service_account_json || '').trim() || !!String(cfg.gdrive_apps_script_url || '').trim())
  };
}

// Tách File ID từ bất kỳ định dạng link Google Drive nào
function extractDriveFileId(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  const m1 = s.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
  if (m1) return m1[1];
  const m2 = s.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (m2) return m2[1];
  const m3 = s.match(/\/d\/([a-zA-Z0-9_-]{10,})/);
  if (m3) return m3[1];
  return '';
}

function buildDriveLinks(fileId) {
  return {
    file_id: fileId,
    view_url: `https://drive.google.com/file/d/${fileId}/view`,
    preview_url: `https://drive.google.com/file/d/${fileId}/preview`,
    direct_url: `https://drive.google.com/uc?export=download&id=${fileId}`,
    thumbnail_url: `https://drive.google.com/thumbnail?id=${fileId}&sz=w1600`
  };
}

function base64Url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function getServiceAccountAccessToken(saJsonStr) {
  let sa = null;
  try { sa = JSON.parse(saJsonStr); } catch (_) {
    throw new Error('JSON Service Account Google Drive không hợp lệ');
  }
  if (!sa.client_email || !sa.private_key) {
    throw new Error('Service Account JSON thiếu client_email hoặc private_key');
  }

  if (tokenCache.token && tokenCache.clientEmail === sa.client_email && Date.now() < tokenCache.expiresAt - 60000) {
    return tokenCache.token;
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  }));
  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  const sig = base64Url(signer.sign(sa.private_key));
  const jwt = `${unsigned}.${sig}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt
    })
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`Không lấy được Google Access Token: ${data.error_description || data.error || res.status}`);
  }

  tokenCache = {
    token: data.access_token,
    clientEmail: sa.client_email,
    expiresAt: Date.now() + (Number(data.expires_in) || 3500) * 1000
  };
  return data.access_token;
}

// Upload bằng Google Drive API v3 (Resumable Upload — ổn định cho cả ảnh & video lớn)
async function uploadViaServiceAccount({ buffer, fileName, mimeType, cfg }) {
  const token = await getServiceAccountAccessToken(cfg.service_account_json);
  const metadata = { name: fileName };
  if (cfg.folder_id) metadata.parents = [cfg.folder_id];

  // Bước 1: Khởi tạo phiên Resumable Upload
  const initRes = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType || 'application/octet-stream',
      'X-Upload-Content-Length': String(buffer.length)
    },
    body: JSON.stringify(metadata)
  });
  const uploadUrl = initRes.headers.get('location');
  if (!initRes.ok || !uploadUrl) {
    const errTxt = await initRes.text().catch(() => '');
    throw new Error(`Khởi tạo upload Google Drive thất bại (${initRes.status}): ${errTxt.slice(0, 200)}`);
  }

  // Bước 2: Đẩy toàn bộ dữ liệu lên Google Drive
  const upRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': mimeType || 'application/octet-stream',
      'Content-Length': String(buffer.length)
    },
    body: buffer
  });
  const uploaded = await upRes.json();
  if (!upRes.ok || !uploaded.id) {
    throw new Error(`Upload dữ liệu Google Drive thất bại: ${uploaded.error?.message || upRes.status}`);
  }

  // Bước 3: Mở quyền "Bất kỳ ai có đường liên kết đều xem được" để hiển thị & Facebook tải được
  await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(uploaded.id)}/permissions?supportsAllDrives=true`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ role: 'reader', type: 'anyone' })
  }).catch(() => {});

  return {
    provider: 'GOOGLE_DRIVE_API',
    ...buildDriveLinks(uploaded.id),
    name: uploaded.name || fileName
  };
}

// Upload qua Google Apps Script Web App (tùy chọn nhanh cho tài khoản Gmail cá nhân)
async function uploadViaAppsScript({ buffer, fileName, mimeType, cfg }) {
  const res = await fetch(cfg.apps_script_url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName,
      mimeType: mimeType || 'application/octet-stream',
      folderId: cfg.folder_id || '',
      dataBase64: buffer.toString('base64')
    })
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || (!data.id && !data.fileId && !data.url)) {
    throw new Error(`Apps Script Google Drive lỗi (${res.status}): ${data?.error || 'Không nhận được fileId/url'}`);
  }
  const fid = data.id || data.fileId || extractDriveFileId(data.url);
  if (fid) {
    return { provider: 'GOOGLE_DRIVE_SCRIPT', ...buildDriveLinks(fid), name: fileName };
  }
  return {
    provider: 'GOOGLE_DRIVE_SCRIPT',
    file_id: '',
    view_url: data.url,
    preview_url: data.url,
    direct_url: data.url,
    thumbnail_url: data.url,
    name: fileName
  };
}

async function uploadBufferToGoogleDrive({ buffer, fileName, mimeType }) {
  const cfg = getGDriveConfig();
  if (!cfg.is_configured) return null;
  if (cfg.service_account_json) {
    return uploadViaServiceAccount({ buffer, fileName, mimeType, cfg });
  }
  if (cfg.apps_script_url) {
    return uploadViaAppsScript({ buffer, fileName, mimeType, cfg });
  }
  return null;
}

async function testGoogleDriveConnection() {
  const cfg = getGDriveConfig();
  if (!cfg.service_account_json && !cfg.apps_script_url) {
    throw new Error('Vui lòng nhập Service Account JSON hoặc Apps Script Web App URL trước khi kiểm tra.');
  }
  if (cfg.service_account_json) {
    const token = await getServiceAccountAccessToken(cfg.service_account_json);
    const checkUrl = cfg.folder_id
      ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cfg.folder_id)}?fields=id,name&supportsAllDrives=true`
      : 'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)';
    const res = await fetch(checkUrl, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || `Lỗi Google Drive API (${res.status})`);
    return {
      success: true,
      mode: 'SERVICE_ACCOUNT',
      detail: cfg.folder_id ? `Kết nối thành công thư mục Drive: "${data.name}" (${data.id})` : `Kết nối thành công Google Drive (${data.user?.emailAddress || 'OK'})`
    };
  }
  return { success: true, mode: 'APPS_SCRIPT', detail: 'Đã cấu hình Apps Script Web App URL — sẵn sàng upload lên Google Drive!' };
}

module.exports = {
  getGDriveConfig,
  extractDriveFileId,
  buildDriveLinks,
  uploadBufferToGoogleDrive,
  testGoogleDriveConnection
};
