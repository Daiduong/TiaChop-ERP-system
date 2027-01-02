// server/ai_harness.js - Lõi điều phối AI Harness nâng cao cho ERP_TC:
// #1 Durable Workflow Engine (checkpoint SQLite, tự phục hồi sau restart, replay từng bước)
// #2 AI Guardrail & Self-Critique Reviewer (kiểm duyệt tự động + vòng tự sửa trước khi trình duyệt)
// #4 Self-Learning Preference Memory (tự học gu chỉnh sửa của người vận hành & ghi nhớ dài hạn)
const { GoogleGenAI } = require('@google/genai');
const { db } = require('./db');
const { getAIConfig } = require('./ai_assistant');
const aiProvider = require('./ai_provider');

// ==========================================
// 1. KHỞI TẠO SCHEMA SQLITE CHO HARNESS
// ==========================================
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_workflow_runs (
    id TEXT PRIMARY KEY,
    workflow_type TEXT NOT NULL, -- FANPAGE_POST
    status TEXT DEFAULT 'RUNNING', -- RUNNING | WAITING_APPROVAL | COMPLETED | FAILED
    current_step TEXT DEFAULT 'ANALYZE', -- ANALYZE | COPYWRITE | GUARDRAIL | DESIGN | WAITING_APPROVAL | PUBLISH | DONE
    steps_json TEXT DEFAULT '[]',
    state_json TEXT DEFAULT '{}',
    post_id TEXT DEFAULT '',
    retry_count INTEGER DEFAULT 0,
    error_message TEXT DEFAULT '',
    created_by TEXT DEFAULT 'AI Harness',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS ai_memory_rules (
    id TEXT PRIMARY KEY,
    scope TEXT DEFAULT 'FANPAGE', -- FANPAGE | CSKH | GLOBAL
    rule_text TEXT NOT NULL,
    source TEXT DEFAULT 'MANUAL', -- MANUAL | AUTO_LEARNED
    hit_count INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_wf_runs_status ON ai_workflow_runs(status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_ai_mem_scope ON ai_memory_rules(scope, is_active);
`);

// ==========================================
// 2. #4 SELF-LEARNING PREFERENCE MEMORY
// ==========================================
function getActiveMemoryRules(scope = 'FANPAGE', limit = 15) {
  return db.prepare(`
    SELECT * FROM ai_memory_rules
    WHERE is_active = 1 AND (scope = ? OR scope = 'GLOBAL')
    ORDER BY source ASC, hit_count DESC, created_at DESC
    LIMIT ?
  `).all(scope, limit);
}

function formatMemoryPromptBlock(scope = 'FANPAGE') {
  const rules = getActiveMemoryRules(scope, 15);
  if (!rules.length) return '';
  // Ghi nhận lượt áp dụng
  const inc = db.prepare('UPDATE ai_memory_rules SET hit_count = hit_count + 1 WHERE id = ?');
  rules.forEach(r => { try { inc.run(r.id); } catch (_) {} });
  return `\nQuy tắc & Gu thương hiệu đã học từ chủ shop (BẮT BUỘC tuân thủ):\n` +
    rules.map((r, i) => `${i + 1}. ${r.rule_text}`).join('\n');
}

function addMemoryRule({ rule_text, scope = 'FANPAGE', source = 'MANUAL' }) {
  const text = String(rule_text || '').trim();
  if (!text || text.length < 4) throw new Error('Nội dung quy tắc quá ngắn');
  // Tránh trùng lặp gần giống
  const dup = db.prepare('SELECT id FROM ai_memory_rules WHERE LOWER(TRIM(rule_text)) = LOWER(TRIM(?)) AND scope = ?').get(text, scope);
  if (dup) return { id: dup.id, duplicate: true };
  const id = `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(`
    INSERT INTO ai_memory_rules (id, scope, rule_text, source, is_active)
    VALUES (?, ?, ?, ?, 1)
  `).run(id, scope, text.slice(0, 260), source);
  return { id, rule_text: text, scope, source };
}

function toggleMemoryRule(id, isActive) {
  db.prepare('UPDATE ai_memory_rules SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, id);
}

function deleteMemoryRule(id) {
  db.prepare('DELETE FROM ai_memory_rules WHERE id = ?').run(id);
}

const LEARN_DIFF_SCHEMA = {
  type: 'object',
  properties: {
    has_style_lesson: { type: 'boolean', description: 'True nếu phát hiện sự thay đổi rõ ràng về phong cách/từ ngữ/cấu trúc đáng ghi nhớ cho các bài sau' },
    rule_text: { type: 'string', description: '1 quy tắc ngắn gọn (dưới 25 từ tiếng Việt) mô tả gu viết bài của chủ shop để AI áp dụng cho các bài sau' }
  },
  required: ['has_style_lesson', 'rule_text']
};

// Tự học từ sự khác biệt giữa bản AI viết gốc và bản người vận hành đã sửa & duyệt
async function learnFromHumanEdit({ originalContent, editedContent, scope = 'FANPAGE' }) {
  const orig = String(originalContent || '').trim();
  const edit = String(editedContent || '').trim();
  if (!orig || !edit || orig === edit) return null;
  // Chỉ học khi người dùng thực sự chỉnh sửa đáng kể (>= 15 ký tự khác biệt)
  if (Math.abs(orig.length - edit.length) < 12 && orig.slice(0, 80) === edit.slice(0, 80)) return null;

  const aiCfg = getAIConfig();
  if (!aiCfg.gemini_api_key && !aiProvider.getOpenRouterConfig().has_openrouter_key) return null;

  try {
    const existingRules = getActiveMemoryRules(scope, 10).map(r => `- ${r.rule_text}`).join('\n');
    const prompt = `So sánh bản bài viết Fanpage do AI tạo và bản đã được chủ shop chỉnh sửa trước khi duyệt:

--- BẢN AI TẠO ---
${orig.slice(0, 1200)}

--- BẢN CHỦ SHOP SỬA & DUYỆT ---
${edit.slice(0, 1200)}

Các quy tắc đã nhớ trước đó (không lặp lại):
${existingRules || '(Chưa có)'}

Hãy rút ra TỐI ĐA 1 quy tắc ngắn gọn, tổng quát về phong cách/giọng văn/cấu trúc mà chủ shop ưa thích để AI áp dụng cho các bài sau. Nếu chỉ sửa lỗi chính tả nhỏ hoặc thay ngày/giá cụ thể thì đặt has_style_lesson = false. Trả về JSON { "has_style_lesson": boolean, "rule_text": string }.`;

    const out = await aiProvider.generateTextWithFallback({
      prompt,
      jsonMode: true,
      geminiRunner: async () => {
        const ai = new GoogleGenAI({ apiKey: aiCfg.gemini_api_key });
        const res = await ai.interactions.create({
          model: 'gemini-3.5-flash-lite',
          input: prompt,
          response_format: { type: 'text', mime_type: 'application/json', schema: LEARN_DIFF_SCHEMA },
          store: false
        });
        return (res.output_text || '{}').trim();
      }
    });
    const raw = String(out.text || '{}').replace(/```(?:json)?|```/gi, '').trim();
    const s = raw.indexOf('{'), e = raw.lastIndexOf('}');
    const parsed = JSON.parse(s >= 0 && e > s ? raw.slice(s, e + 1) : raw);
    if (parsed.has_style_lesson && parsed.rule_text && parsed.rule_text.trim().length >= 8) {
      return addMemoryRule({ rule_text: parsed.rule_text.trim(), scope, source: 'AUTO_LEARNED' });
    }
    return null;
  } catch (err) {
    console.warn('⚠️ [AI Self-Learning]:', err.message);
    return null;
  }
}

// ==========================================
// 3. #2 PARALLEL GUARDRAIL & AI REVIEWER
// ==========================================
const GUARDRAIL_SCHEMA = {
  type: 'object',
  properties: {
    score: { type: 'integer', description: 'Điểm chất lượng bài viết từ 0 đến 100' },
    verdict: { type: 'string', enum: ['PASS', 'REVISE'] },
    issues: { type: 'array', items: { type: 'string' }, description: 'Danh sách điểm cần cải thiện (rỗng nếu đạt chuẩn)' },
    revision_hint: { type: 'string', description: 'Hướng dẫn sửa ngắn gọn cho AI Copywriter nếu cần viết lại' }
  },
  required: ['score', 'verdict', 'issues']
};

function runDeterministicGuardrails({ title, content, hashtags, contactFooter }) {
  const issues = [];
  let penalty = 0;
  const text = `${title || ''}\n${content || ''}`.trim();
  const words = text.split(/\s+/).filter(Boolean).length;

  if (words < 50) {
    issues.push(`Bài viết quá ngắn (${words} từ, nên từ 120–250 từ để đủ sức thuyết phục).`);
    penalty += 25;
  } else if (words > 550) {
    issues.push(`Bài viết quá dài (${words} từ), khách lướt Facebook dễ bỏ qua.`);
    penalty += 12;
  }

  // Kiểm tra lộ từ khóa kỹ thuật / giá vốn nội bộ
  if (/\b(total_cost|unit_cost|giá vốn|biên lợi nhuận|actual_supplier_cost|NO_LAM)\b/i.test(text)) {
    issues.push('Phát hiện thuật ngữ nội bộ / giá vốn nhạy cảm trong bài đăng công khai!');
    penalty += 40;
  }

  // Kiểm tra chính sách Facebook Ads (spam / cam kết tuyệt đối)
  if (/(rẻ nhất thế giới|cam kết 100%|miễn phí hoàn toàn 100%|chữa dứt điểm)/i.test(text)) {
    issues.push('Chứa cụm từ dễ bị Facebook đánh giá phóng đại / hạn chế hiển thị.');
    penalty += 20;
  }

  // Kiểm tra tỷ lệ chữ IN HOA quá cao (gây cảm giác spam)
  const letters = text.replace(/[^a-zA-ZÀ-ỹ]/g, '');
  const upperLetters = text.replace(/[^A-ZÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚĂĐĨŨƠƯẠ-Ỹ]/g, '');
  if (letters.length > 40 && (upperLetters.length / letters.length) > 0.42) {
    issues.push('Tỷ lệ chữ IN HOA quá cao (>42%), dễ bị Facebook giảm tương tác.');
    penalty += 15;
  }

  // Kiểm tra hashtag
  if (!String(hashtags || '').includes('#')) {
    issues.push('Thiếu hashtag (#) hỗ trợ tìm kiếm trên Facebook.');
    penalty += 8;
  }

  // Kiểm tra khối thông tin liên hệ cố định
  const cleanFooter = String(contactFooter || '').trim();
  if (cleanFooter && !String(content || '').includes(cleanFooter.split('\n').pop().trim())) {
    issues.push('Chưa thấy khối thông tin liên hệ cố định ở cuối bài.');
    penalty += 10;
  }

  const score = Math.max(10, 100 - penalty);
  return { score, passed: score >= 80 && issues.length === 0, issues };
}

async function evaluatePostGuardrail({ title, content, hashtags, contactFooter, useAiReviewer = true }) {
  const det = runDeterministicGuardrails({ title, content, hashtags, contactFooter });
  const allIssues = [...det.issues];
  let finalScore = det.score;
  let revisionHint = '';

  const aiCfg = getAIConfig();
  if (useAiReviewer && (aiCfg.gemini_api_key || aiProvider.getOpenRouterConfig().has_openrouter_key)) {
    try {
      const memBlock = getActiveMemoryRules('FANPAGE', 10).map((r, i) => `${i + 1}. ${r.rule_text}`).join('\n');
      const prompt = `Bạn là Nhân viên AI QA/Guardrail kiểm duyệt bài đăng Facebook cho Công ty In Tia Chớp trước khi trình Giám đốc duyệt.
Tiêu đề: ${title}
Nội dung:
${content}
Hashtags: ${hashtags}

${memBlock ? `Quy tắc chủ shop đã dạy:\n${memBlock}\n` : ''}
Hãy chấm điểm (0-100) theo tiêu chí: 2 dòng mở đầu có thu hút không, có đúng nghiệp vụ in ấn không, có tuân thủ quy tắc chủ shop không, có tự nhiên không sáo rỗng không. Nếu điểm < 80 đặt verdict = REVISE và nêu rõ revision_hint. Trả về JSON { "score": number, "verdict": "PASS"|"REVISE", "issues": [], "revision_hint": "" }.`;

      const out = await aiProvider.generateTextWithFallback({
        prompt,
        jsonMode: true,
        geminiRunner: async () => {
          const ai = new GoogleGenAI({ apiKey: aiCfg.gemini_api_key });
          const res = await ai.interactions.create({
            model: 'gemini-3.5-flash-lite',
            input: prompt,
            response_format: { type: 'text', mime_type: 'application/json', schema: GUARDRAIL_SCHEMA },
            store: false
          });
          return (res.output_text || '{}').trim();
        }
      });
      const raw = String(out.text || '{}').replace(/```(?:json)?|```/gi, '').trim();
      const s = raw.indexOf('{'), e = raw.lastIndexOf('}');
      const aiReview = JSON.parse(s >= 0 && e > s ? raw.slice(s, e + 1) : raw);
      if (typeof aiReview.score === 'number') {
        finalScore = Math.min(det.score, Math.round((det.score * 0.4) + (aiReview.score * 0.6)));
      }
      if (Array.isArray(aiReview.issues)) {
        aiReview.issues.forEach(it => { if (it && !allIssues.includes(it)) allIssues.push(it); });
      }
      revisionHint = aiReview.revision_hint || '';
    } catch (err) {
      console.warn('⚠️ [AI Guardrail Reviewer fallback to deterministic]:', err.message);
    }
  }

  return {
    score: Math.max(0, Math.min(100, finalScore)),
    verdict: finalScore >= 80 ? 'PASS' : 'REVISE',
    issues: allIssues,
    revision_hint: revisionHint || (allIssues.length ? allIssues.join('; ') : '')
  };
}

// ==========================================
// 4. #1 DURABLE WORKFLOW ENGINE (CHECKPOINT & REPLAY)
// ==========================================
function createWorkflowRun({ workflowType = 'FANPAGE_POST', initialState = {}, createdBy = 'AI Harness' }) {
  const id = `wfr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(`
    INSERT INTO ai_workflow_runs (id, workflow_type, status, current_step, steps_json, state_json, created_by)
    VALUES (?, ?, 'RUNNING', 'ANALYZE', '[]', ?, ?)
  `).run(id, workflowType, JSON.stringify(initialState), createdBy);
  return id;
}

function checkpointWorkflowStep(runId, { step, stepStatus = 'DONE', note = '', statePatch = {}, nextStep = null, runStatus = null, postId = null, errorMessage = '' }) {
  const row = db.prepare('SELECT * FROM ai_workflow_runs WHERE id = ?').get(runId);
  if (!row) return;
  let steps = [];
  let state = {};
  try { steps = JSON.parse(row.steps_json || '[]'); } catch (_) {}
  try { state = JSON.parse(row.state_json || '{}'); } catch (_) {}

  const existingIdx = steps.findIndex(s => s.step === step);
  const entry = { step, status: stepStatus, note: String(note || '').slice(0, 260), at: new Date().toISOString() };
  if (existingIdx >= 0) steps[existingIdx] = entry;
  else steps.push(entry);

  const mergedState = { ...state, ...statePatch };
  db.prepare(`
    UPDATE ai_workflow_runs
    SET current_step = ?, status = ?, steps_json = ?, state_json = ?,
        post_id = COALESCE(NULLIF(?, ''), post_id),
        error_message = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    nextStep || step,
    runStatus || row.status,
    JSON.stringify(steps),
    JSON.stringify(mergedState),
    postId || '',
    String(errorMessage || '').slice(0, 400),
    runId
  );
}

function getWorkflowRun(runId) {
  const row = db.prepare('SELECT * FROM ai_workflow_runs WHERE id = ?').get(runId);
  if (!row) return null;
  let steps = [];
  let state = {};
  try { steps = JSON.parse(row.steps_json || '[]'); } catch (_) {}
  try { state = JSON.parse(row.state_json || '{}'); } catch (_) {}
  return { ...row, steps, state };
}

function listRecentWorkflowRuns(limit = 12) {
  return db.prepare('SELECT * FROM ai_workflow_runs ORDER BY updated_at DESC LIMIT ?').all(limit).map(r => {
    let steps = [];
    try { steps = JSON.parse(r.steps_json || '[]'); } catch (_) {}
    return {
      id: r.id,
      workflow_type: r.workflow_type,
      status: r.status,
      current_step: r.current_step,
      post_id: r.post_id,
      retry_count: r.retry_count,
      error_message: r.error_message,
      created_by: r.created_by,
      updated_at: r.updated_at,
      steps
    };
  });
}

const WORKFLOW_STEP_ORDER = ['ANALYZE', 'COPYWRITE', 'GUARDRAIL', 'DESIGN', 'WAITING_APPROVAL', 'APPROVAL', 'PUBLISH'];

// #5 Time-Travel Replay: tua ngược workflow về bất kỳ bước nào để chạy lại từ đó (không tốn lại các bước trước)
function rewindWorkflowToStep(runId, targetStep = 'COPYWRITE', stateOverrides = {}) {
  const row = db.prepare('SELECT * FROM ai_workflow_runs WHERE id = ?').get(runId);
  if (!row) throw new Error('Không tìm thấy phiên workflow để tua ngược');
  const step = String(targetStep || 'COPYWRITE').toUpperCase();
  const idx = WORKFLOW_STEP_ORDER.indexOf(step);
  if (idx < 0 || idx > 3) {
    throw new Error(`Bước tua ngược không hợp lệ (${step}). Chỉ hỗ trợ: ANALYZE, COPYWRITE, GUARDRAIL, DESIGN.`);
  }

  let steps = [];
  let state = {};
  try { steps = JSON.parse(row.steps_json || '[]'); } catch (_) {}
  try { state = JSON.parse(row.state_json || '{}'); } catch (_) {}

  const keptSteps = steps.filter(s => {
    const si = WORKFLOW_STEP_ORDER.indexOf(s.step);
    return si >= 0 && si < idx;
  });

  const nextState = { ...state };
  if (idx <= 0) {
    delete nextState.chosenTopic;
    delete nextState.chosenAngle;
    delete nextState.demandInsight;
    delete nextState.bestSlot;
  }
  if (idx <= 1) {
    delete nextState.draft;
    delete nextState.guardrail;
    delete nextState.revisionCount;
  }
  if (idx <= 2) {
    delete nextState.guardrail;
    delete nextState.revisionCount;
  }
  if (idx <= 3) {
    delete nextState.mediaUrl;
  }
  if (stateOverrides && typeof stateOverrides === 'object') {
    Object.assign(nextState, stateOverrides);
  }

  db.prepare(`
    UPDATE ai_workflow_runs
    SET status = 'RUNNING', current_step = ?, steps_json = ?, state_json = ?,
        retry_count = retry_count + 1, error_message = '', updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(step, JSON.stringify(keptSteps), JSON.stringify(nextState), runId);

  return getWorkflowRun(runId);
}

module.exports = {
  // Memory (#4)
  getActiveMemoryRules,
  formatMemoryPromptBlock,
  addMemoryRule,
  toggleMemoryRule,
  deleteMemoryRule,
  learnFromHumanEdit,
  // Guardrail (#2)
  runDeterministicGuardrails,
  evaluatePostGuardrail,
  // Durable Workflow (#1) & Time-Travel (#5)
  WORKFLOW_STEP_ORDER,
  createWorkflowRun,
  checkpointWorkflowStep,
  rewindWorkflowToStep,
  getWorkflowRun,
  listRecentWorkflowRuns
};
