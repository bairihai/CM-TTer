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
  // 通天塔排位赛与赛季（复活版，达博士1段赠 219 卓越派派龟专属蛋）
  '/games/now',
  '/game/my',
  '/game/rank',
  '/game/team/rank',
  '/ranking_race/get_info',
  '/ranking_race/match',
  '/ranking_race/prepare_answer',
  '/ranking_race/answer_choice_question',
  '/ranking_race/answer_blank_question',
  '/ranking_race/answer_yesno_question',
  '/ranking_race/answer_operation_question',
  '/ranking_race/settle',
  '/ranking_race/escape',
  '/ranking_race/list_ranking',
  '/ranking_race/list_history_ranking',
  // 每日签到、积分奖励与公告配置
  '/checkin/get_info',
  '/checkin/recv_reward',
  '/scorereward/get_reward_info',
  '/scorereward/recv_reward',
  '/notice/config_url',
  '/notice/post_url',
  '/notice/user',
  // 通天塔官网 (/tower/#/home & /winners) 离线复活接口
  '/config',
  '/tiger/tob/rank',
  '/tiger/tob/user',
  '/tob/website/configs',
  '/tob/website/resources',
  '/tob/website/resource_tags',
];

const TOWER_ARCHIVE_PATH = path.join(__dirname, 'rules-tob', 'tower-website-archive.json');
let towerArchive = { configs: {}, tags: {}, resources: {} };
try {
  if (fs.existsSync(TOWER_ARCHIVE_PATH)) {
    towerArchive = JSON.parse(fs.readFileSync(TOWER_ARCHIVE_PATH, 'utf8'));
  }
} catch (e) {
  console.log('[game-server-tob] 官网离线快照加载失败:', e.message);
}

// 排位赛段位阶梯（对齐官服真实贴图 avatar_json.division_001~030 & gem_001~006，博士1段 1200 分解锁 219 卓越派派龟专属蛋）
// 对齐官服 /ranking_race/get_info 段位表：新秀1段(0分)起步，1200分起晋级博士1段解锁 219 卓越派派龟
const QUALIFIER_SEGMENTS = [
  { min: 0,    name: '新秀1段', icon: 'avatar_json.division_001', gem: 'avatar_json.gem_001', levelup: 100 },
  { min: 100,  name: '新秀3段', icon: 'avatar_json.division_003', gem: 'avatar_json.gem_001', levelup: 100 },
  { min: 200,  name: '见习1段', icon: 'avatar_json.division_006', gem: 'avatar_json.gem_002', levelup: 200 },
  { min: 400,  name: '见习5段', icon: 'avatar_json.division_010', gem: 'avatar_json.gem_002', levelup: 200 },
  { min: 600,  name: '学者1段', icon: 'avatar_json.division_011', gem: 'avatar_json.gem_003', levelup: 300 },
  { min: 900,  name: '学者5段', icon: 'avatar_json.division_015', gem: 'avatar_json.gem_003', levelup: 300 },
  { min: 1200, name: '博士1段', icon: 'avatar_json.division_021', gem: 'avatar_json.gem_004', levelup: 400, isDoctor: true },
  { min: 1600, name: '博士5段', icon: 'avatar_json.division_025', gem: 'avatar_json.gem_005', levelup: 500, isDoctor: true },
  { min: 2100, name: '院士5段', icon: 'avatar_json.division_030', gem: 'avatar_json.gem_006', levelup: 0,   isDoctor: true },
];

function getTodayDateKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getSegmentByScore(score) {
  const s = Math.max(0, Number(score) || 0);
  let idx = 0;
  for (let i = 0; i < QUALIFIER_SEGMENTS.length; i++) {
    if (s >= QUALIFIER_SEGMENTS[i].min) idx = i;
  }
  const cur = QUALIFIER_SEGMENTS[idx];
  const next = QUALIFIER_SEGMENTS[idx + 1] || null;
  return {
    idx,
    name: cur.name,
    icon: cur.icon,
    gem: cur.gem,
    isDoctor: !!cur.isDoctor,
    levelup_points: cur.levelup || 400,
    upgrade_need: next ? Math.max(0, next.min - s) : -1,
  };
}

// 对齐官服 /ranking_race/get_info 实采 5 个正式赛季列表
const QUALIFIER_SEASONS = [
  { entity: { id: 1, name: '彩虹桥计划', open_time: 20190725, close_time: 20190915 }, in_season: false },
  { entity: { id: 2, name: '日不落计划', open_time: 20191102, close_time: 20191214 }, in_season: false },
  { entity: { id: 3, name: '双春鼠计划', open_time: 20200118, close_time: 20200229 }, in_season: false },
  { entity: { id: 4, name: '源码精灵友谊赛', open_time: 20200509, close_time: 20200609 }, in_season: false },
  { entity: { id: 6, name: '科学防控,战胜疫情', open_time: 20210601, close_time: 20210731 }, in_season: true },
];

const QUALIFIER_BOTS = [
  { nick: '彩虹桥守望者', icon: 'avatar_json.head_002', icon_rim: 'frame_002', animation: 'frame_002', skin: { id: 1502, name: '编程猫', res: 'bcm', sort: 2 }, baseAcc: 0.6 },
  { nick: '算法小猫', icon: 'avatar_json.head_008', icon_rim: 'frame_001', animation: 'frame_001', skin: { id: 1501, name: '阿短', res: 'a_duan', sort: 1 }, baseAcc: 0.5 },
  { nick: '日不落研究员', icon: 'avatar_json.head_012', icon_rim: 'frame_003', animation: 'frame_003', skin: { id: 1501, name: '阿短', res: 'a_duan', sort: 1 }, baseAcc: 0.7 },
  { nick: '星海极客', icon: 'avatar_json.head_015', icon_rim: 'frame_002', animation: 'frame_002', skin: { id: 1502, name: '编程猫', res: 'bcm', sort: 2 }, baseAcc: 0.55 },
];

let qualifierMatchState = null;

// ==================== 常量与默认路线/关卡数据 ====================

const { bundlePath, dataPath, resolveLocalBankPath } = require('./data-paths');
const SAVE_PATH = dataPath('save-tob.json');
const QUESTION_BANK_PATH = bundlePath('rules-tob', 'question-bank.json');
const LOCAL_BANK_PATH = resolveLocalBankPath('rules-tob');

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
    has_score_reward: true,
    checkin_active: true,
    can_checkin: true,
    ranking_race: { race_info: null, escape_info: null },
    ranking_award: { segment_award: null, rank_award: null },
    qualifier: {
      score: 0,
      win_times: 0,
      total_times: 0,
      doctor_egg_claimed: false,
    },
    checkin_day: 0,
    score_reward_claimed: false,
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
  const { correct_choice_submit_id, correct_choice_submit_ids, correct_yesno_submit_id, correct_blank_answer, ai_solution_code, ai_solution_ac, ai_attempts, _line_id, _level, ...publicFields } = q;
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
  if (p === 'gm/set_qualifier_score' && m === 'POST') {
    if (user) {
      if (!user.qualifier) user.qualifier = { score: 0, win_times: 0, total_times: 0, doctor_egg_claimed: false };
      user.qualifier.score = Math.max(0, Number((body && body.score) || 0));
      syncSessionAndSave();
    }
    return [200, { ok: true, qualifier: user ? user.qualifier : null }];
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

  // ---- 每次业务请求前先同步共享钱包，防双窗口交叉操作时旧内存态写盘覆盖大富翁/源码精灵新奖励 ----
  if (user) sharedWallet.pullIntoUser(user, 'tob');

  // ---- 用户信息与换装持久化 ----
  if (p === 'user/getuserinfo' && m === 'GET') {
    return [200, user || buildDefaultUser()];
  }
  if (p === 'user/getusercomminfo' && m === 'GET') {
    const u = user || buildDefaultUser();
    return [200, {
      user_id: u.user_id || 1000001,
      nick: u.nick || '彪悍勇猛白日海',
      gold: typeof u.gold === 'number' ? u.gold : 5000,
      icon: u.icon || 'avatar_json.head_005',
      icon_rim: u.icon_rim || 'frame_001',
      animation: u.animation || 'frame_001',
      skin: u.skin || 'skin_001',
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
      // 仅首通里程碑宝箱关（第 1 关及每 4 关）赠 1 枚大富翁骰子，避免刷关通胀
      if (pass && firstChest && (playedLevel === 1 || playedLevel % 4 === 0)) {
        sharedWallet.grantReward({ dice: 1 });
      }
      // 1:1 对齐官服：通天塔首通宝箱同步投递 mail_type=8（通天塔奖励）邮件，切回源码精灵大厅自动弹 ShowAwardLayer（标记已计入钱包防双发）
      if (pass && firstChest) {
        const mailItems = [{ prop_id: 800, num: 100 }];
        const creditedIds = [800];
        if (rewardEggId) {
          mailItems.push({ prop_id: rewardEggId, num: 1 });
          creditedIds.push(rewardEggId);
        }
        sharedWallet.enqueueMail({
          mail_type: 8,
          title: '通天塔奖励',
          content: '训练师真厉害！这是你在通天塔答题获得的奖励，请收下~',
          expiretime: 7,
          reward_items: mailItems,
          wallet_credited_ids: creditedIds,
        });
      }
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

  // ==================== 通天塔排位赛与赛季（永续复活版） ====================

  if (p === 'games/now' && m === 'GET') {
    const now = Math.floor(Date.now() / 1000);
    return [200, {
      has_game: true,
      game: {
        id: 5,
        name: 'S5赛季 · 双春鼠永续赛（CM-TTer 复活版）',
        status: 'RUNNING',
        start_time: now - 86400 * 7,
        end_time: now + 86400 * 365,
        official_website_image_url: 'https://static.codemao.cn/officialWeb/HJTYKMK5r',
        post_url: '/__monopoly',
      },
    }];
  }

  if (p === 'game/my' && m === 'GET') {
    const q = (user && user.qualifier) || { score: 1050, win_times: 6, total_times: 8 };
    const seg = getSegmentByScore(q.score);
    return [200, {
      score: q.score,
      rank: 3,
      segment_name: seg.name,
      win_times: q.win_times,
      total_times: q.total_times,
      team_info: null,
    }];
  }

  if ((p === 'game/rank' || p === 'game/team/rank') && m === 'GET') {
    const q = (user && user.qualifier) || { score: 1050, win_times: 6 };
    return [200, {
      items: [
        { rank: 1, nick: '日不落研究员', score: 1680, succ_times: 24 },
        { rank: 2, nick: '彩虹桥守望者', score: 1320, succ_times: 17 },
        { rank: 3, nick: (user && user.nick) || '彪悍勇猛白日海', score: q.score, succ_times: q.win_times, self: true },
      ],
    }];
  }

  if (p === 'ranking_race/get_info' && m === 'GET') {
    if (user && !user.qualifier) {
      user.qualifier = { score: 0, win_times: 0, total_times: 0, doctor_egg_claimed: false };
    }
    const q = (user && user.qualifier) || { score: 0, win_times: 0, total_times: 0 };
    const seg = getSegmentByScore(q.score);
    return [200, {
      score: q.score,
      segment: seg.icon,
      segment_name: seg.name,
      res_gem: seg.gem,
      season: 6,
      season_name: '科学防控,战胜疫情',
      in_season: true,
      begin_time: 20200101,
      end_time: 20991231,
      upgrade_need: seg.upgrade_need,
      levelup_points: seg.levelup_points,
      succ_times: q.win_times,
      win_times: q.win_times,
      total_times: q.total_times,
      seasons: QUALIFIER_SEASONS,
    }];
  }

  if (p === 'ranking_race/match' && (m === 'POST' || m === 'GET')) {
    if (user && !user.qualifier) {
      user.qualifier = { score: 1050, win_times: 6, total_times: 8, doctor_egg_claimed: false };
    }
    const q = (user && user.qualifier) || { score: 1050, win_times: 6, total_times: 8 };
    const mySeg = getSegmentByScore(q.score);
    const bot = QUALIFIER_BOTS[Math.floor(Math.random() * QUALIFIER_BOTS.length)];
    const picked = pickRandomQuestions(5, null);
    const questions = picked.map((qItem, idx) => ({
      question_info: qItem,
      answer_time: qItem.type && qItem.type.id === 10 ? 90 : 30,
      first_score: 200,
      second_score: 120,
      index: idx,
    }));
    const oppo_ret = questions.map((item) => ({
      correct: Math.random() < bot.baseAcc,
      cost_time: Math.max(4, Math.min(item.answer_time - 2, Math.floor(6 + Math.random() * 14))),
    }));
    const oppo_score = oppo_ret.reduce((acc, r, i) => acc + (r.correct ? questions[i].second_score : 0), 0);
    qualifierMatchState = {
      bot,
      questions,
      oppo_ret,
      oppo_score,
      my_ret: [],
      my_score: 0,
      currentIndex: 0,
      questionStartTs: Date.now(),
    };
    return [200, {
      score: q.score,
      segment: mySeg.icon,
      escape_dec_score: 30,
      pass_seconds: 0,
      question_index: 0,
      ret: [],
      oppo_nick: bot.nick,
      oppo_icon: bot.icon,
      oppo_icon_rim: bot.icon_rim,
      oppo_animation: bot.animation,
      oppo_skin: bot.skin,
      oppo_segment: mySeg.icon,
      oppo_score,
      oppo_ret,
      questions,
    }];
  }

  if (p === 'ranking_race/prepare_answer' && (m === 'POST' || m === 'GET')) {
    if (qualifierMatchState) qualifierMatchState.questionStartTs = Date.now();
    return [200, { ok: true, server_time: Math.floor(Date.now() / 1000) }];
  }

  if (
    m === 'POST' && (
      p === 'ranking_race/answer_choice_question' ||
      p === 'ranking_race/answer_blank_question' ||
      p === 'ranking_race/answer_yesno_question' ||
      p === 'ranking_race/answer_operation_question'
    )
  ) {
    const { qid, answers } = extractAnswerPayload(body);
    const question = findQuestion(qid);
    const judgeResult = question
      ? judgeAnswer(question, answers)
      : { correct: true, correctIds: null, note: '' };
    const costTime = qualifierMatchState
      ? Math.max(1, Math.round((Date.now() - qualifierMatchState.questionStartTs) / 1000))
      : 5;
    if (qualifierMatchState) {
      const idx = qualifierMatchState.my_ret.length;
      const qCfg = qualifierMatchState.questions[idx] || { first_score: 200, second_score: 120 };
      const oppoR = qualifierMatchState.oppo_ret[idx] || { correct: false, cost_time: 15 };
      if (judgeResult.correct) {
        qualifierMatchState.my_score += (costTime <= oppoR.cost_time || !oppoR.correct)
          ? qCfg.first_score
          : qCfg.second_score;
      }
      qualifierMatchState.my_ret.push({ correct: judgeResult.correct, cost_time: costTime });
      qualifierMatchState.currentIndex++;
    }
    const resp = question
      ? buildAnswerResponse(question, judgeResult)
      : { correct: true, status: 'AC', analysis: '' };
    return [200, Object.assign(resp, { cost_time: costTime })];
  }

  if (p === 'ranking_race/settle' && (m === 'POST' || m === 'GET')) {
    if (user && !user.qualifier) {
      user.qualifier = { score: 0, win_times: 0, total_times: 0, doctor_egg_claimed: false };
    }
    const q = (user && user.qualifier) || { score: 0, win_times: 0, total_times: 0, doctor_egg_claimed: false };
    const beforeScore = q.score;
    const beforeSeg = getSegmentByScore(beforeScore);
    const myScore = qualifierMatchState ? qualifierMatchState.my_score : 600;
    const oppoScore = qualifierMatchState ? qualifierMatchState.oppo_score : 360;
    const oppoNick = (qualifierMatchState && qualifierMatchState.bot && qualifierMatchState.bot.nick) || '算法小猫';
    const status = myScore > oppoScore ? 'WIN' : (myScore === oppoScore ? 'DRAW' : 'LOSE');
    const delta = status === 'WIN' ? 100 : (status === 'DRAW' ? 20 : -20);
    q.score = Math.max(0, beforeScore + delta);
    q.total_times = (q.total_times || 0) + 1;
    if (status === 'WIN') q.win_times = (q.win_times || 0) + 1;

    const afterSeg = getSegmentByScore(q.score);
    let doctorEggGranted = false;
    if (user) {
      if (status === 'WIN') {
        user.gold = (user.gold || 0) + 150;
        sharedWallet.grantReward({ dice: 1 });
      }
      // 官方原版限定联动：通天塔排位赛达到博士 1 段（>=1200 分）自动赠送 219 卓越派派龟专属蛋！
      if (afterSeg.isDoctor && !q.doctor_egg_claimed) {
        q.doctor_egg_claimed = true;
        doctorEggGranted = true;
        sharedWallet.grantReward({ eggs: [{ egg_id: 219, count: 1 }] });
        sharedWallet.pullIntoUser(user, 'tob');
      }
      syncSessionAndSave();
      if (status === 'WIN' || doctorEggGranted) {
        const mailItems = [];
        const creditedIds = [];
        if (status === 'WIN') {
          mailItems.push({ prop_id: 800, num: 150 });
          creditedIds.push(800);
        }
        if (doctorEggGranted) {
          mailItems.push({ prop_id: 219, num: 1 });
          creditedIds.push(219);
        }
        sharedWallet.enqueueMail({
          mail_type: 8,
          title: '通天塔奖励',
          content: doctorEggGranted
            ? '恭喜晋级通天塔排位赛博士1段！这是你的专属【卓越派派龟】与排位胜利奖励，请收下~'
            : '训练师真厉害！这是你在通天塔排位赛获胜的奖励，请收下~',
          expiretime: 7,
          reward_items: mailItems,
          wallet_credited_ids: creditedIds,
        });
      }
    }
    qualifierMatchState = null;

    // QualifierSettleView._setProgress 按 levelup_points 创建小格 Image，归一化到 5 格防渲染数百节点
    const barTotal = 5;
    const barNeed = afterSeg.upgrade_need < 0
      ? -1
      : Math.min(barTotal, Math.max(0, Math.ceil((afterSeg.upgrade_need / (afterSeg.levelup_points || 400)) * barTotal)));

    return [200, {
      status,
      score: myScore,
      oppo_score: oppoScore,
      oppo_nick: oppoNick,
      score_before: beforeScore,
      segment_score: q.score,
      segment_before: beforeSeg.icon,
      segment: afterSeg.icon,
      segment_name: afterSeg.name,
      levelup_points: barTotal,
      upgrade_need: barNeed,
      doctor_egg_granted: doctorEggGranted,
      trigger_share: status === 'WIN'
        ? { display: true, name: afterSeg.name, title: doctorEggGranted ? '晋级博士1段并解锁【卓越派派龟】专属蛋！' : `通天塔排位胜利 · ${afterSeg.name}` }
        : null,
    }];
  }

  if (p === 'ranking_race/escape' && (m === 'POST' || m === 'GET')) {
    if (user && user.qualifier) {
      user.qualifier.score = Math.max(0, (user.qualifier.score || 0) - 30);
      syncSessionAndSave();
    }
    qualifierMatchState = null;
    return [200, { ok: true, dec_score: 30 }];
  }

  if ((p === 'ranking_race/list_ranking' || p === 'ranking_race/list_history_ranking') && m === 'GET') {
    const q = (user && user.qualifier) || { score: 1050, win_times: 6 };
    const mySeg = getSegmentByScore(q.score);
    const list = [
      { rank: 1, nick: '日不落研究员', icon: 'avatar_json.head_012', icon_rim: 'frame_003', animation: 'frame_003', segment: getSegmentByScore(1680).icon, succ_times: 24, score: 1680 },
      { rank: 2, nick: '彩虹桥守望者', icon: 'avatar_json.head_002', icon_rim: 'frame_002', animation: 'frame_002', segment: getSegmentByScore(1320).icon, succ_times: 17, score: 1320 },
      { rank: 3, nick: (user && user.nick) || '彪悍勇猛白日海', icon: (user && user.icon) || 'avatar_json.head_005', icon_rim: (user && user.icon_rim) || 'frame_001', animation: (user && user.animation) || 'frame_001', segment: mySeg.icon, succ_times: q.win_times, score: q.score },
      { rank: 4, nick: '星海极客', icon: 'avatar_json.head_015', icon_rim: 'frame_002', animation: 'frame_002', segment: getSegmentByScore(860).icon, succ_times: 9, score: 860 },
      { rank: 5, nick: '算法小猫', icon: 'avatar_json.head_008', icon_rim: 'frame_001', animation: 'frame_001', segment: getSegmentByScore(540).icon, succ_times: 5, score: 540 },
    ].sort((a, b) => b.score - a.score).map((row, idx) => Object.assign({}, row, { rank: idx + 1 }));
    const myRow = list.find(r => r.nick === ((user && user.nick) || '彪悍勇猛白日海')) || list[2];
    return [200, {
      rank: myRow.rank,
      score: q.score,
      succ_times: q.win_times,
      segment: mySeg.icon,
      ranking: list,
    }];
  }

  // ==================== 通天塔签到 & 积分奖励 ====================

  if (p === 'checkin/get_info' && m === 'GET') {
    const today = getTodayDateKey();
    const day = (user && user.checkin_day) || 0;
    const checkedToday = !!(user && user.checkin_last_date === today);
    const canSignToday = day < 7 && !checkedToday;
    // 克制贴合官服日常签到：1~6 天温和晶石，第 7 天赠普通源码蛋（绝不膨胀送故宫蛋）
    const CHECKIN_GOLD = [100, 150, 200, 250, 300, 400, 0];
    const days = Array.from({ length: 7 }, (_, i) => {
      const isSeventh = i === 6;
      const status = i < day ? 2 : (i === day && canSignToday ? 1 : 0);
      return {
        day: i + 1,
        status,
        award: isSeventh
          ? { type: 5, num: 1, icon: 'avatar_json.gem_003', name: '普通源码蛋' }
          : { type: 3, num: CHECKIN_GOLD[i], icon: 'activity_json.prize_gold', name: '源码晶石' },
      };
    });
    return [200, {
      display_title: '通天塔每日补给签到',
      display: '每日签到领源码晶石，连续签到第 7 天赠普通源码蛋！',
      can_checkin: canSignToday,
      checkin_days: days,
    }];
  }

  if (p === 'checkin/recv_reward' && m === 'POST') {
    const today = getTodayDateKey();
    const CHECKIN_GOLD = [100, 150, 200, 250, 300, 400, 0];
    let gainedGold = 0;
    let gainedDice = 0;
    if (user && user.checkin_day < 7 && user.checkin_last_date !== today) {
      user.checkin_day = Math.min(7, (user.checkin_day || 0) + 1);
      user.checkin_last_date = today;
      gainedGold = CHECKIN_GOLD[user.checkin_day - 1] || 0;
      user.gold = (user.gold || 0) + gainedGold;
      user.can_checkin = false;
      const rewardEggs = user.checkin_day === 7 ? [{ egg_id: 201, count: 1 }] : [];
      gainedDice = user.checkin_day === 7 ? 1 : 0;
      if (gainedDice > 0 || rewardEggs.length > 0) {
        sharedWallet.grantReward({ dice: gainedDice, eggs: rewardEggs });
        sharedWallet.pullIntoUser(user, 'tob');
      }
      syncSessionAndSave();
      const mailItems = [];
      const creditedIds = [];
      if (gainedGold > 0) {
        mailItems.push({ prop_id: 800, num: gainedGold });
        creditedIds.push(800);
      }
      if (rewardEggs.length > 0) {
        mailItems.push({ prop_id: 201, num: 1 });
        creditedIds.push(201);
      }
      if (mailItems.length > 0) {
        sharedWallet.enqueueMail({
          mail_type: 8,
          title: '通天塔奖励',
          content: '训练师真厉害！这是你在通天塔每日签到获得的奖励，请收下~',
          expiretime: 7,
          reward_items: mailItems,
          wallet_credited_ids: creditedIds,
        });
      }
    }
    return [200, { ok: true, gold: gainedGold, dice: gainedDice }];
  }

  if (p === 'scorereward/get_reward_info' && m === 'GET') {
    // 对齐 Activity.ts._getRewardInfo：直接返回数组，id 1001=金币 / 506=头像框 / 23=头像
    return [200, [
      { id: 1001, num: 500 },
      { id: 506, num: 1 },
    ]];
  }

  if (p === 'scorereward/recv_reward' && m === 'POST') {
    if (user && !user.score_reward_claimed) {
      user.score_reward_claimed = true;
      user.has_score_reward = false;
      user.gold = (user.gold || 0) + 500;
      syncSessionAndSave();
      sharedWallet.enqueueMail({
        mail_type: 8,
        title: '通天塔奖励',
        content: '训练师真厉害！这是你在通天塔积分活动获得的奖励，请收下~',
        expiretime: 7,
        reward_items: [{ prop_id: 800, num: 500 }],
        wallet_credited_ids: [800],
      });
    }
    return [200, { ok: true, awards: [{ id: 1001, num: 500 }] }];
  }

  if (p === 'notice/config_url' || p === 'notice/post_url' || p === 'notice/user') {
    if (p === 'notice/config_url' && q && q.key === 'checkin_url') {
      return [200, { exist: true, url: 'http://127.0.0.1:28553/__monopoly' }];
    }
    return [200, { exist: false, url: '' }];
  }

  // ==================== 通天塔官网 (/tower/#/home & /winners) 复活接口 ====================

  if (p === 'config' && m === 'GET') {
    return [200, {
      api: { host: 'https://api.codemao.cn', tob: 'https://tob-api.codemao.cn' },
      env: 'production',
    }];
  }

  if (p === 'tiger/tob/rank' && m === 'GET') {
    const q = (user && user.qualifier) || { score: 1050, win_times: 6 };
    const topTen = [
      { sort: 1, highest_rank: 1, nickname: '日不落研究员', avatar_url: '', level: 35, score: 1680, self: false },
      { sort: 2, highest_rank: 2, nickname: '彩虹桥守望者', avatar_url: '', level: 31, score: 1320, self: false },
      { sort: 3, highest_rank: 3, nickname: (user && user.nick) || '彪悍勇猛白日海', avatar_url: '', level: 24, score: q.score, self: true },
      { sort: 4, highest_rank: 4, nickname: '星海极客', avatar_url: '', level: 18, score: 860, self: false },
      { sort: 5, highest_rank: 5, nickname: '算法小猫', avatar_url: '', level: 12, score: 540, self: false },
    ];
    return [200, {
      top_ten: topTen,
      user_rank: topTen[2],
      nearby_rank: {
        ranked_above: [topTen[1]],
        ranked_below: [topTen[3]],
      },
    }];
  }

  if (p === 'tiger/tob/user' && m === 'GET') {
    const q = (user && user.qualifier) || { score: 1050, win_times: 6 };
    const seg = getSegmentByScore(q.score);
    return [200, {
      user_id: (user && user.user_id) || 1000001,
      nickname: (user && user.nick) || '彪悍勇猛白日海',
      avatar_url: '',
      score: q.score,
      segment_name: seg.name,
      badges: ['通天塔探索者', seg.name],
    }];
  }

  if (p === 'tob/website/configs' && m === 'GET') {
    const sys = (query && query.system) || 'activity';
    return [200, (towerArchive.configs && towerArchive.configs[sys]) || []];
  }

  if (p === 'tob/website/resource_tags' && m === 'GET') {
    const t = (query && query.type) || 'notice';
    return [200, (towerArchive.tags && towerArchive.tags[t]) || []];
  }

  if (p === 'tob/website/resources' && m === 'GET') {
    const t = (query && query.type) || 'notice';
    const tagId = query && query.tag_id ? Number(query.tag_id) : null;
    const limit = query && query.limit ? Number(query.limit) : 100;
    let rows = (towerArchive.resources && towerArchive.resources[t]) || [];
    if (tagId) rows = rows.filter(r => Number(r.tag_id) === tagId);
    return [200, rows.slice(0, limit)];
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
