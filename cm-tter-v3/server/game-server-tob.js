/**
 * tob（通天塔）品牌专属私服模块（完整闭环版）
 *
 * 与 trainer 的 game-server.js 完全平行、独立，持久化至 server/save-tob.json。
 *
 * 已实现：
 *   - 账号与个人资料（脱敏默认档案、昵称/头像/头像框/角色皮肤/在线时长更新与持久化）
 *   - 探索路线与关卡进度：/explore/getlines、/explore/getlineinfo（4 条路线 × 35 关动态推进与宝箱状态）
 *   - 探索答题系统：/explore/getlevelinfo、/explore/list_simple_question、
 *     /explore/answer_choice_question、/explore/answer_blank_question、
 *     /explore/answer_yesno_question、/explore/answer_operation_question、
 *     /explore/run_operation_question、/explore/skip_question、/explore/request_settle
 *   - Python 操作题本地沙箱判题：自动检测本机 python/python3，对带 test_datas 的题目执行
 *     受限子进程（-I 隔离模式 + 2s 超时 + 空环境变量）比对输出；无 Python 时优雅降级放行
 *   - GM 接口：/gm/state、/gm/set、/gm/reset
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const sharedWallet = require('./shared-wallet');

// ==================== tob 已知 API 路径 ====================

const KNOWN_API_PATHS = [
  '/gm/state',
  '/gm/set',
  '/gm/reset',
  // 用户与认证（干净脱敏 + 持久化）
  '/user/getuserinfo',
  '/user/getusercomminfo',
  '/user/updatenick',
  '/user/updateicon',
  '/user/updateiconrim',
  '/user/skin',
  '/user/play_time',
  '/user/list_random_nickname',
  '/user/listallicons',
  '/user/listalliconrims',
  '/tiger/user',
  '/tiger/v3/web/accounts/profile',
  '/tiger/v3/web/accounts/login/security',
  // 探索路线与答题闭环
  '/explore/getlines',
  '/explore/getlineinfo',
  '/explore/getlevelinfo',
  '/explore/list_simple_question',
  '/explore/answer_choice_question',
  '/explore/answer_blank_question',
  '/explore/answer_yesno_question',
  '/explore/answer_operation_question',
  '/explore/run_operation_question',
  '/explore/skip_question',
  '/explore/request_settle',
];

// ==================== 常量与默认路线/关卡数据 ====================

const SAVE_PATH = path.join(__dirname, 'save-tob.json');
const QUESTION_BANK_PATH = path.join(__dirname, 'rules-tob', 'question-bank.json');
const LOCAL_BANK_PATH = path.join(__dirname, 'rules-tob', 'local-bank.json');

const TOB_LINES = [
  {
    id: 55,
    position: 1,
    description: '适合图形化编程初学者挑战的游玩乐园。',
    line_entity: {
      id: 1, type: 1, res_portal: 'portal_a',
      animation_idle: 'Portal_1_idle', animation_hover: 'Portal_1_hover', animation_open: 'Portal_1_open',
      name: '萌新乐园', line_icon: 'other_json.line_icon_01',
    },
  },
  {
    id: 56,
    position: 2,
    description: '以图形化积木运用知识为主的学习中心。',
    line_entity: {
      id: 2, type: 1, res_portal: 'portal_a',
      animation_idle: 'Portal_2_idle', animation_hover: 'Portal_2_hover', animation_open: 'Portal_2_open',
      name: '图形化中心', line_icon: 'other_json.line_icon_02',
    },
  },
  {
    id: 57,
    position: 3,
    description: '以 Python 编程语言为主的训练工厂。',
    line_entity: {
      id: 3, type: 1, res_portal: 'portal_a',
      animation_idle: 'Portal_3_idle', animation_hover: 'Portal_3_hover', animation_open: 'Portal_3_open',
      name: 'Python工厂', line_icon: 'other_json.line_icon_03',
    },
  },
  {
    id: 58,
    position: 4,
    description: '以 Python 算法逻辑为主的实验空间。',
    line_entity: {
      id: 4, type: 1, res_portal: 'portal_a',
      animation_idle: 'Portal_4_idle', animation_hover: 'Portal_4_hover', animation_open: 'Portal_4_open',
      name: '算法实验空间', line_icon: 'other_json.line_icon_04',
    },
  },
];

const LEVEL_NAMES = [
  '变色花实验', '气球实验', '电池实验', '磁力线实验', '彩虹实验',
  '水笛实验', '重力实验', '光线折射', '音叉共振', '浮力探索',
  '热胀冷缩', '电磁感应', '刺猬实验', '棱镜分光', '气压挑战',
  '摆锤周期', '静电火花', '液氮奇观', '光纤传讯', '齿轮传动',
  '杠杆平衡', '涡流现象', '声波定位', '激光测距', '无线传输',
  '逻辑门阵', '二叉探索', '递归迷宫', '贪心之路', '动态规划',
  '图论桥梁', '分治星环', '回溯圣殿', '算法核心', '通天之巅',
];

const ALL_ICONS = Array.from({ length: 20 }, (_, i) => ({
  id: i + 1,
  name: `训练师头像 #${i + 1}`,
  icon: `avatar_json.head_${String(i + 1).padStart(3, '0')}`,
  owned: true,
}));

const ALL_RIMS = [
  { id: 1, name: '经典蓝框', icon_rim: 'frame_001', animation: 'frame_001', owned: true },
  { id: 2, name: '星光金框', icon_rim: 'frame_002', animation: 'frame_002', owned: true },
  { id: 3, name: '源码紫框', icon_rim: 'frame_003', animation: 'frame_003', owned: true },
];

const RANDOM_NICKNAMES = [
  { id: 101, nickname: '源码探索者' },
  { id: 102, nickname: '星海程序员' },
  { id: 103, nickname: '算法小猫' },
  { id: 104, nickname: '通天塔旅人' },
];

// ==================== 默认用户状态（脱敏纯净 + 持久化） ====================

function buildDefaultUser() {
  return {
    user_id: 1000001,
    nick: '彪悍勇猛白日海',
    sex: 1,
    icon: 'avatar_json.head_005',
    skin: { id: 1501, name: '阿短', res: 'a_duan', sort: 1 },
    icon_rim: 'frame_001',
    animation: 'frame_001',
    gold: 2000,
    open_maptype_list: [1],
    has_score_reward: false,
    checkin_active: false,
    can_checkin: false,
    ranking_race: { race_info: null, escape_info: null },
    ranking_award: { segment_award: null, rank_award: null },
    eggs_info: {
      not_gain_eggs: [],
      had_gain_eggs: [
        { egg_id: 201, count: 2 },
        { egg_id: 202, count: 1 },
        { egg_id: 203, count: 1 },
        { egg_id: 205, count: 0 },
      ],
    },
    play_time: 150,
    // 按路线记录关卡进度与分数：{ [lineId]: { open_level, scores: { [lv]: score }, chests: { [lv]: true } } }
    progress: {
      '55': { open_level: 1, scores: {}, chests: {} },
      '56': { open_level: 1, scores: {}, chests: {} },
      '57': { open_level: 1, scores: {}, chests: {} },
      '58': { open_level: 1, scores: {}, chests: {} },
    },
  };
}

const DEFAULT_USER = buildDefaultUser();

const DEFAULT_STATE = {
  online: false,
  user: null,
  lastLogin: null,
};

function loadSave() {
  try {
    if (!fs.existsSync(SAVE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(SAVE_PATH, 'utf8'));
    if (raw && raw.user) {
      deepMerge(DEFAULT_USER, raw.user);
      console.log('[game-server-tob] 存档恢复: save-tob.json');
    }
  } catch (e) {
    console.log('[game-server-tob] 存档恢复失败:', e.message);
  }
}

function persistSave() {
  try {
    const user = gameState.user || DEFAULT_USER;
    fs.writeFileSync(SAVE_PATH, JSON.stringify({ user, savedAt: new Date().toISOString() }, null, 2));
    sharedWallet.pushFromUser(user, 'tob');
  } catch (e) {
    console.log('[game-server-tob] 存档写盘失败:', e.message);
  }
}

loadSave();
sharedWallet.pullIntoUser(DEFAULT_USER, 'tob');

const sessions = {};
let currentSessionId = null;

function freshUser() {
  const u = JSON.parse(JSON.stringify(DEFAULT_USER));
  sharedWallet.pullIntoUser(u, 'tob');
  return u;
}

let gameState = JSON.parse(JSON.stringify(DEFAULT_STATE));

function syncSessionAndSave() {
  if (currentSessionId) {
    sessions[currentSessionId] = JSON.parse(JSON.stringify(gameState));
  }
  persistSave();
}

function getLineProgress(user, lineId) {
  const key = String(lineId || 58);
  if (!user.progress) user.progress = {};
  if (!user.progress[key]) {
    user.progress[key] = { open_level: 1, scores: {}, chests: {} };
  }
  return user.progress[key];
}

// ==================== 题库与本地 Python 沙箱判题 ====================

let questionBank = { config: {}, questions: [], linesMeta: {}, levels: {} };
function loadQuestionBank() {
  let base = { config: {}, questions: [], linesMeta: {}, levels: {} };
  try {
    base = Object.assign(base, JSON.parse(fs.readFileSync(QUESTION_BANK_PATH, 'utf8')));
  } catch (e) {
    console.log(`[game-server-tob] 默认题库加载失败: ${e.message}`);
  }
  const byId = new Map();
  for (const q of (base.questions || [])) {
    if (q && q.id) byId.set(q.id, q);
  }
  let localCount = 0;
  let localLevels = 0;
  try {
    if (fs.existsSync(LOCAL_BANK_PATH)) {
      const local = JSON.parse(fs.readFileSync(LOCAL_BANK_PATH, 'utf8'));
      for (const q of (local.questions || [])) {
        if (q && q.id) {
          byId.set(q.id, q);
          localCount++;
        }
      }
      if (local.linesMeta && typeof local.linesMeta === 'object') {
        base.linesMeta = Object.assign({}, base.linesMeta, local.linesMeta);
      }
      if (local.levels && typeof local.levels === 'object') {
        base.levels = Object.assign({}, base.levels, local.levels);
        localLevels = Object.keys(local.levels).length;
      }
    }
  } catch (e) {
    console.log(`[game-server-tob] 本地扩展题库加载失败: ${e.message}`);
  }
  base.questions = Array.from(byId.values());
  questionBank = base;
  console.log(
    `[game-server-tob] 题库加载: 共 ${questionBank.questions.length} 题` +
    (localCount ? `（含本地扩展 ${localCount} 题 / ${localLevels} 关）` : '')
  );
}
loadQuestionBank();

// 检测本机 Python 命令（仅探测一次）
let cachedPythonCmd = undefined;
function detectPython() {
  if (cachedPythonCmd !== undefined) return cachedPythonCmd;
  for (const cmd of ['python', 'python3', 'py']) {
    try {
      const r = spawnSync(cmd, ['--version'], { timeout: 2000, encoding: 'utf8' });
      if (r.status === 0 && (r.stdout + r.stderr).toLowerCase().includes('python')) {
        cachedPythonCmd = cmd;
        console.log(`[game-server-tob] 检测到本地 Python 判题引擎: ${cmd} (${(r.stdout || r.stderr).trim()})`);
        return cachedPythonCmd;
      }
    } catch (e) {}
  }
  cachedPythonCmd = null;
  console.log('[game-server-tob] 未检测到本地 Python，操作题将使用降级放行模式');
  return null;
}

// 安全沙箱运行 Python 代码并比对测试用例
function judgePythonOperation(q, rawCode) {
  const code = String(rawCode || '').trim();
  if (!code) {
    return { correct: false, note: '<p>代码为空，请先编写解法后再提交。</p>' };
  }
  const cases = (q.operation && (q.operation.test_datas || q.operation.example_datas)) || [];
  if (!cases.length) {
    return { correct: true, note: '' };
  }
  const py = detectPython();
  if (!py) {
    return { correct: true, note: '<p>（未检测到本机 Python 环境，已自动放行通过）</p>' };
  }

  // 基础危险导入静态拦截，防止离线题库误跑破坏性系统命令
  const forbidden = /\b(import\s+os|from\s+os\b|import\s+subprocess|from\s+subprocess\b|import\s+shutil|__import__\s*\(\s*['"]os['"]|open\s*\()/i;
  if (forbidden.test(code)) {
    return { correct: false, note: '<p>安全提示：本地判题沙箱禁止文件/系统调用，请仅使用标准输入输出解题。</p>' };
  }

  for (let i = 0; i < cases.length; i++) {
    const tc = cases[i];
    const stdin = tc.input !== undefined ? String(tc.input) + '\n' : '';
    const expected = String(tc.output !== undefined ? tc.output : '').trim().replace(/\r\n/g, '\n');
    const r = spawnSync(py, ['-I', '-c', code], {
      input: stdin,
      timeout: 2000,
      maxBuffer: 65536,
      encoding: 'utf8',
      env: {},
    });
    if (r.error) {
      const msg = r.error.code === 'ETIMEDOUT' ? '运行超时（> 2 秒）' : r.error.message;
      return { correct: false, note: `<p>用例 #${i + 1} 执行失败：${msg}</p>` };
    }
    if (r.status !== 0) {
      const errLine = String(r.stderr || '').trim().split('\n').pop() || '运行时错误';
      return { correct: false, note: `<p>用例 #${i + 1} 报错：<code>${errLine}</code></p>` };
    }
    const actual = String(r.stdout || '').trim().replace(/\r\n/g, '\n');
    if (actual !== expected) {
      return {
        correct: false,
        note: `<p>用例 #${i + 1} 未通过：输入 <code>${tc.input}</code>，期望输出 <code>${expected}</code>，实际输出 <code>${actual || '(空)'}</code></p>`,
      };
    }
  }
  return { correct: true, note: `<p>✅ 本地 Python 判题通过（全部 ${cases.length} 组用例 AC）。</p>` };
}

// 答题局内状态
let answerState = {
  lineId: 58,
  level: 1,
  currentQuestions: [],
  currentIndex: 0,
  correctCount: 0,
  skippedIds: [],
};

function resetAnswerState() {
  answerState = {
    lineId: (questionBank.config && questionBank.config.default_line_id) || 58,
    level: 1,
    currentQuestions: [],
    currentIndex: 0,
    correctCount: 0,
    skippedIds: [],
  };
}
resetAnswerState();

function toPublicQuestion(q) {
  const { correct_choice_submit_id, correct_choice_submit_ids, correct_yesno_submit_id, correct_blank_answer, _line_id, _level, ...publicFields } = q;
  return publicFields;
}

function pickRandomQuestions(n, lineId) {
  let pool = questionBank.questions.slice();
  if (lineId) {
    const byLine = pool.filter(q => q._line_id === lineId);
    if (byLine.length >= Math.min(n, 3)) pool = byLine;
  }
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, Math.min(n, pool.length)).map(toPublicQuestion);
}

function pickQuestionsForLevel(lineId, level, fallbackCount) {
  const key = `${lineId}:${level}`;
  const ids = questionBank.levels && questionBank.levels[key];
  if (Array.isArray(ids) && ids.length > 0) {
    const matched = ids.map(id => findQuestion(id)).filter(Boolean);
    if (matched.length > 0) return matched.map(toPublicQuestion);
  }
  return pickRandomQuestions(fallbackCount, lineId);
}

function findQuestion(id) {
  return questionBank.questions.find(q => q.id === id);
}

// 题型枚举（与游戏 views.QuestionType 一致）
const QT = { SINGLE_CHOICE: 1, MULTI_CHOICE: 2, JUDGE: 3, TRUE_OR_FALSE: 6, OPERATION: 10, SINGLE_BLANK: 20, MULTI_BLANK: 21 };

function extractAnswerPayload(body) {
  if (!body) return { qid: undefined, answers: [] };
  const keys = ['answer_choice', 'answer_blank', 'answer_yesno', 'answer_operation'];
  for (const k of keys) {
    if (body[k] && typeof body[k] === 'object') {
      const a = body[k].answer;
      const answers = Array.isArray(a) ? a : (a === undefined || a === null ? [] : [a]);
      return { qid: body[k].question_id, answers };
    }
  }
  const a = body.answer;
  return { qid: body.question_id, answers: a === undefined || a === null ? [] : [].concat(a) };
}

function correctChoiceIds(q) {
  if (Array.isArray(q.correct_choice_submit_ids) && q.correct_choice_submit_ids.length) {
    return q.correct_choice_submit_ids.map(String);
  }
  if (q.correct_choice_submit_id !== undefined && q.correct_choice_submit_id !== null) {
    return [String(q.correct_choice_submit_id)];
  }
  return null;
}

function judgeAnswer(q, answers) {
  const typeId = q.type && q.type.id;
  if (typeId === QT.SINGLE_CHOICE || typeId === QT.MULTI_CHOICE) {
    const correctIds = correctChoiceIds(q);
    if (!correctIds) return { correct: true, correctIds: null, note: '' };
    const user = answers.map(String);
    const same = user.length === correctIds.length && correctIds.every(id => user.indexOf(id) !== -1);
    return { correct: same, correctIds, note: '' };
  }
  if (typeId === QT.TRUE_OR_FALSE || typeId === QT.JUDGE) {
    if (q.correct_yesno_submit_id !== undefined && q.correct_yesno_submit_id !== null) {
      return { correct: String(answers[0]) === String(q.correct_yesno_submit_id), correctIds: null, note: '' };
    }
    return { correct: true, correctIds: null, note: '' };
  }
  if (typeId === QT.SINGLE_BLANK || typeId === QT.MULTI_BLANK) {
    if (q.correct_blank_answer !== undefined && q.correct_blank_answer !== null) {
      const norm = (s) => String(s).replace(/\s+/g, '').toLowerCase();
      return { correct: norm(answers[0]) === norm(q.correct_blank_answer), correctIds: null, note: '' };
    }
    return { correct: true, correctIds: null, note: '' };
  }
  if (typeId === QT.OPERATION) {
    const res = judgePythonOperation(q, answers[0]);
    return { correct: res.correct, correctIds: null, note: res.note || '' };
  }
  return { correct: true, correctIds: null, note: '' };
}

function buildAnswerResponse(q, judgeResult) {
  const typeId = q.type && q.type.id;
  let choiceAnswer = null;
  let blankAnswer = null;
  let yesnoAnswer = 0;
  let operationAnswer = null;
  if ((typeId === QT.SINGLE_CHOICE || typeId === QT.MULTI_CHOICE) && judgeResult.correctIds) {
    choiceAnswer = judgeResult.correctIds.map(Number);
  }
  if ((typeId === QT.SINGLE_BLANK || typeId === QT.MULTI_BLANK) && q.correct_blank_answer != null) {
    blankAnswer = { answer: String(q.correct_blank_answer) };
  }
  if (typeId === QT.TRUE_OR_FALSE || typeId === QT.JUDGE) {
    const first = q.yes_no && q.yes_no[0];
    yesnoAnswer = (first && q.correct_yesno_submit_id != null &&
      String(first.submit_id) === String(q.correct_yesno_submit_id)) || (!q.yes_no || !q.correct_yesno_submit_id) ? 1 : 0;
  }
  if (typeId === QT.OPERATION && q.operation) {
    operationAnswer = Object.assign({}, q.operation, {
      test_datas: q.operation.test_datas || q.operation.example_datas || [],
    });
  }
  const analysisHtml = (judgeResult.note || '') + (q.analysis || '');
  return {
    correct: judgeResult.correct,
    status: '',
    type: q.type,
    blank_answer: blankAnswer,
    choice_answer: choiceAnswer,
    yesno_answer: yesnoAnswer,
    operation_answer: operationAnswer,
    analysis: analysisHtml,
  };
}

// ==================== 登录 / 登出 ====================

function genSessionId() {
  return crypto.randomBytes(16).toString('hex');
}

function login(existingSessionId) {
  const sid = existingSessionId || genSessionId();
  gameState.online = true;
  gameState.user = freshUser();
  gameState.lastLogin = new Date().toISOString();
  sessions[sid] = JSON.parse(JSON.stringify(gameState));
  currentSessionId = sid;
  return sid;
}

function logout(sid) {
  delete sessions[sid];
  if (currentSessionId === sid) {
    const keys = Object.keys(sessions);
    currentSessionId = keys.length > 0 ? keys[keys.length - 1] : null;
    if (currentSessionId) {
      gameState = JSON.parse(JSON.stringify(sessions[currentSessionId]));
    } else {
      gameState = JSON.parse(JSON.stringify(DEFAULT_STATE));
    }
  }
}

// ==================== 路由分发 ====================

function handleApi(method, reqPath, body, query) {
  const m = (method || 'GET').toUpperCase();
  const p = reqPath.replace(/^\/api\//, '').replace(/\/$/, '');
  const q = query || {};
  const user = gameState.user;

  // ---- 登录 / 登出 ----
  if (p === 'trainer/user/login' && m === 'POST') {
    const sid = login(body && body.session_token);
    return [200, { session_token: sid, user: gameState.user }];
  }
  if (p === 'trainer/user/logout' && m === 'POST') {
    logout(currentSessionId);
    return [200, {}];
  }
  if (p === 'tiger/v3/web/accounts/login/security' && m === 'POST') {
    return [200, {
      auth: { token: 'offline-local-token', phone_number: '' },
      user_info: { id: user ? user.user_id : 1000001, nickname: user ? user.nick : '彪悍勇猛白日海' },
    }];
  }

  // ---- GM 管理接口 ----
  if (p === 'gm/set' && m === 'POST') {
    try {
      deepMerge(gameState, body || {});
      syncSessionAndSave();
      return [200, { state: gameState }];
    } catch (e) {
      return [500, { error: e.message }];
    }
  }
  if (p === 'gm/state' && m === 'GET') {
    return [200, { gameState, sessions: Object.keys(sessions).length, currentSessionId }];
  }
  if (p === 'gm/reset' && m === 'POST') {
    const fresh = buildDefaultUser();
    Object.keys(DEFAULT_USER).forEach(k => delete DEFAULT_USER[k]);
    Object.assign(DEFAULT_USER, fresh);
    sharedWallet.resetWallet(DEFAULT_USER, 'tob');
    gameState = JSON.parse(JSON.stringify(DEFAULT_STATE));
    Object.keys(sessions).forEach(k => delete sessions[k]);
    currentSessionId = null;
    login();
    resetAnswerState();
    persistSave();
    return [200, { ok: true }];
  }

  // ---- 用户信息与换装持久化 ----
  if (p === 'user/getuserinfo' && m === 'GET') {
    return [200, user || buildDefaultUser()];
  }
  if (p === 'user/getusercomminfo' && m === 'GET') {
    return [200, {
      user_id: user ? user.user_id : 1000001,
      nick: user ? user.nick : '彪悍勇猛白日海',
      icon: user ? user.icon : 'avatar_json.head_005',
      icon_rim: user ? user.icon_rim : 'frame_001',
    }];
  }
  if (p === 'tiger/user' && m === 'GET') {
    return [200, {
      id: user ? user.user_id : 1000001,
      username: '',
      nickname: user ? user.nick : '彪悍勇猛白日海',
      sex: 'm',
      description: 'CM-TTer 本地离线私服训练师',
      gold: user ? user.gold : 2000,
      platform_code: 0,
      full_name: '',
      avatar_url: '',
      date_of_birth: 0,
      current_activity: '探索通天塔',
      is_bound: true,
      phone_number: '',
    }];
  }
  if (p === 'tiger/v3/web/accounts/profile' && m === 'GET') {
    return [200, {
      id: user ? user.user_id : 1000001,
      nickname: user ? user.nick : '彪悍勇猛白日海',
      avatar_url: '',
      fullname: '',
      sex: 1,
      birthday: 0,
      qq: '',
      description: 'CM-TTer 本地离线私服训练师',
      grade: 12,
      grade_desc: '训练师',
    }];
  }
  if (p === 'user/updatenick' && m === 'POST') {
    if (user && body && (body.nick || body.nickname)) {
      user.nick = String(body.nick || body.nickname).slice(0, 20);
      syncSessionAndSave();
    }
    return [200, { nick: user ? user.nick : '' }];
  }
  if (p === 'user/updateicon' && m === 'POST') {
    if (user && body && body.icon) {
      user.icon = String(body.icon);
      syncSessionAndSave();
    }
    return [200, { icon: user ? user.icon : '' }];
  }
  if (p === 'user/updateiconrim' && m === 'POST') {
    if (user && body && (body.icon_rim || body.rim)) {
      user.icon_rim = String(body.icon_rim || body.rim);
      user.animation = user.icon_rim;
      syncSessionAndSave();
    }
    return [200, { icon_rim: user ? user.icon_rim : '' }];
  }
  if (p === 'user/skin' && m === 'POST') {
    if (user && body) {
      user.skin = Object.assign({}, user.skin || {}, body);
      syncSessionAndSave();
    }
    return [200, user ? user.skin : {}];
  }
  if (p === 'user/play_time') {
    if (user) {
      user.play_time = (user.play_time || 0) + 60;
      syncSessionAndSave();
    }
    return [200, { play_time: user ? user.play_time : 0 }];
  }
  if (p === 'user/list_random_nickname' && m === 'GET') {
    return [200, RANDOM_NICKNAMES];
  }
  if (p === 'user/listallicons' && m === 'GET') {
    return [200, ALL_ICONS];
  }
  if (p === 'user/listalliconrims' && m === 'GET') {
    return [200, ALL_RIMS];
  }

  // ==================== 探索路线与关卡进度 ====================

  if (p === 'explore/getlines' && m === 'GET') {
    return [200, { lines: TOB_LINES }];
  }

  if (p === 'explore/getlineinfo' && m === 'GET') {
    const lineId = Number(q.mapId || q.map_id || q.line_id || 58);
    const prog = user ? getLineProgress(user, lineId) : { open_level: 1, scores: {}, chests: {} };
    const meta = questionBank.linesMeta && questionBank.linesMeta[String(lineId)];
    const names = (meta && Array.isArray(meta.level_names) && meta.level_names.length > 0)
      ? meta.level_names
      : LEVEL_NAMES;
    const maxLevel = (meta && meta.max_level) || names.length;
    const openLevel = Math.min(maxLevel, Math.max(1, prog.open_level || 1));
    const levelList = Array.from({ length: maxLevel }, (_, idx) => {
      const lv = idx + 1;
      const name = names[idx] || `第 ${lv} 关`;
      const hasChest = lv === 1 || lv % 4 === 0 || lv === maxLevel;
      return {
        level: lv,
        score: prog.scores[String(lv)] || 0,
        name,
        chest_info: hasChest ? {
          animation_res: 'chest_001',
          animation: 'Open',
          name: `第 ${lv} 关宝箱`,
          awards: [{ type: 5, id: 800, num: 100, name: '源码晶石', icon: 'trainer_800' }],
          gain_flag: !!prog.chests[String(lv)],
        } : null,
      };
    });
    return [200, {
      cur_level: openLevel,
      level_name: names[openLevel - 1] || `第 ${openLevel} 关`,
      open_level: openLevel,
      max_level: maxLevel,
      level_list: levelList,
    }];
  }

  // ==================== 探索答题系统 ====================

  if (p === 'explore/getlevelinfo' && m === 'GET') {
    const reqLine = Number(q.mapId || q.map_id || q.line_id || answerState.lineId || 58);
    const reqLevel = Number(q.level || answerState.level || 1);
    if (answerState.currentQuestions.length === 0 || answerState.lineId !== reqLine || answerState.level !== reqLevel) {
      const n = (questionBank.config && questionBank.config.questions_per_round) || 5;
      answerState.lineId = reqLine;
      answerState.level = reqLevel;
      answerState.currentQuestions = pickQuestionsForLevel(reqLine, reqLevel, n);
      answerState.currentIndex = 0;
      answerState.correctCount = 0;
      answerState.skippedIds = [];
    }
    return [200, {
      question_list: answerState.currentQuestions,
      timestamp: Date.now(),
    }];
  }

  if (p === 'explore/list_simple_question' && m === 'GET') {
    if (answerState.currentQuestions.length === 0) {
      const n = (questionBank.config && questionBank.config.questions_per_round) || 5;
      answerState.currentQuestions = pickRandomQuestions(n);
      answerState.currentIndex = 0;
      answerState.correctCount = 0;
      answerState.skippedIds = [];
    }
    const simpleList = answerState.currentQuestions.map(x => ({ id: x.id, name: x.name }));
    return [200, { question_list: simpleList }];
  }

  if ((p === 'explore/answer_choice_question' ||
       p === 'explore/answer_blank_question' ||
       p === 'explore/answer_yesno_question' ||
       p === 'explore/answer_operation_question') && m === 'POST') {
    const { qid, answers } = extractAnswerPayload(body);
    const question = findQuestion(qid);
    if (!question) {
      return [200, {
        correct: false,
        status: '',
        type: { id: 1, name: '单项选择题' },
        blank_answer: null,
        choice_answer: null,
        yesno_answer: 0,
        operation_answer: null,
        analysis: '<p>题目不存在</p>',
      }];
    }
    const judgeResult = judgeAnswer(question, answers);
    if (judgeResult.correct) {
      answerState.correctCount++;
    }
    answerState.currentIndex++;
    return [200, buildAnswerResponse(question, judgeResult)];
  }

  // POST /explore/run_operation_question — 操作题中途「检测代码」（走真实本地 Python 判题）
  if (p === 'explore/run_operation_question' && m === 'POST') {
    const { qid, answers } = extractAnswerPayload(body);
    const question = findQuestion(qid);
    if (!question) {
      return [200, {
        correct: false,
        status: '',
        type: { id: 10, name: 'Python操作题' },
        blank_answer: null,
        choice_answer: null,
        yesno_answer: 0,
        operation_answer: null,
        analysis: '<p>题目不存在</p>',
      }];
    }
    const res = judgePythonOperation(question, answers[0]);
    return [200, buildAnswerResponse(question, { correct: res.correct, correctIds: null, note: res.note })];
  }

  if (p === 'explore/skip_question' && m === 'POST') {
    const qid = body && body.question_id;
    if (qid) answerState.skippedIds.push(qid);
    answerState.currentIndex++;
    const question = findQuestion(qid);
    if (!question) {
      return [200, {
        id: 0,
        type: { id: 1, name: '单项选择题' },
        blank_answer: null,
        choice_answer: null,
        yesno_answer: null,
        operation_answer: null,
        analysis: '',
      }];
    }
    const typeId = question.type && question.type.id;
    const resp = buildAnswerResponse(question, { correct: false, correctIds: correctChoiceIds(question), note: '' });
    return [200, {
      id: question.id,
      type: question.type,
      blank_answer: resp.blank_answer,
      choice_answer: resp.choice_answer,
      yesno_answer: (typeId === QT.TRUE_OR_FALSE || typeId === QT.JUDGE) ? resp.yesno_answer : null,
      operation_answer: resp.operation_answer,
      analysis: resp.analysis,
    }];
  }

  // POST /explore/request_settle — 结算并推进关卡、发放宝箱金币
  if (p === 'explore/request_settle' && m === 'POST') {
    const lineId = Number((body && (body.map_id || body.line_id)) || answerState.lineId || 58);
    const playedLevel = Number((body && body.level) || answerState.level || 1);
    const correctCount = answerState.correctCount;
    const passScore = (questionBank.config && questionBank.config.pass_score) || 3;
    const pass = correctCount >= passScore;

    let nextLevel = playedLevel;
    let firstChest = false;
    let rewardEggId = 0;
    if (user) {
      const prog = getLineProgress(user, lineId);
      const prevBest = prog.scores[String(playedLevel)] || 0;
      if (correctCount > prevBest) prog.scores[String(playedLevel)] = correctCount;
      if (pass) {
        nextLevel = Math.min(LEVEL_NAMES.length, Math.max(prog.open_level || 1, playedLevel + 1));
        prog.open_level = nextLevel;
        if (!prog.chests[String(playedLevel)]) {
          prog.chests[String(playedLevel)] = true;
          firstChest = true;
          user.gold = (user.gold || 0) + 100;
          // 首通宝箱关卡（第 1 关及每 4 关）额外奖励 1 颗源码蛋，自动联动同步到源码精灵培养器
          if (playedLevel === 1 || playedLevel % 4 === 0) {
            rewardEggId = (playedLevel % 8 === 0) ? 202 : 201;
            if (!user.eggs_info) user.eggs_info = { not_gain_eggs: [], had_gain_eggs: [] };
            if (!Array.isArray(user.eggs_info.had_gain_eggs)) user.eggs_info.had_gain_eggs = [];
            const eggRow = user.eggs_info.had_gain_eggs.find(e => e.egg_id === rewardEggId);
            if (eggRow) eggRow.count = (eggRow.count || 0) + 1;
            else user.eggs_info.had_gain_eggs.push({ egg_id: rewardEggId, count: 1 });
          }
        }
      }
      syncSessionAndSave();
    } else if (pass) {
      nextLevel = playedLevel + 1;
      firstChest = true;
    }

    const awards = [];
    if (pass) {
      awards.push({ type: 5, id: 800, num: 100, name: '源码晶石', icon: 'trainer_800' });
      if (rewardEggId) {
        awards.push({
          type: 5,
          id: rewardEggId,
          num: 1,
          name: rewardEggId === 202 ? '稀有源码蛋' : '普通源码蛋',
          icon: 'trainer_' + rewardEggId,
        });
      }
    }

    const result = {
      pass,
      score: correctCount,
      cur_level: nextLevel,
      chest_info: {
        animation_res: pass ? 'chest_001' : '',
        animation: pass ? 'Open' : '',
        name: pass ? (firstChest ? '首通宝箱' : '通关宝箱') : '',
        awards,
        gain_flag: pass,
      },
    };
    resetAnswerState();
    return [200, result];
  }

  return null;
}

// ==================== 工具 ====================

function deepMerge(target, source) {
  for (const key in source) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    if (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key])) {
      if (!target[key] || typeof target[key] !== 'object') target[key] = {};
      deepMerge(target[key], source[key]);
    } else {
      target[key] = source[key];
    }
  }
}

login();

module.exports = {
  handleApi,
  gameState,
  login,
  logout,
  KNOWN_API_PATHS,
};
