/**
 * CM-TTer v3 端到端全链路自动化测试
 * 覆盖：源码精灵全套私服玩法 + 通天塔私服与本地 Python 沙箱判题 + 品牌切换与隐私防泄漏断言
 */

const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');

const SERVER_DIR = path.join(__dirname, '..', 'server');
const SAVE_TRAINER = path.join(SERVER_DIR, 'save.json');
const SAVE_TOB = path.join(SERVER_DIR, 'save-tob.json');
const SAVE_MONOPOLY = path.join(SERVER_DIR, 'save-monopoly.json');
const SHARED_WALLET = path.join(SERVER_DIR, 'shared-wallet.json');
const BRANDS_PATH = path.join(SERVER_DIR, 'brands.json');

// 备份本地已有存档与品牌设置，测试结束后还原
const backupFiles = [SAVE_TRAINER, SAVE_TOB, SAVE_MONOPOLY, SHARED_WALLET, BRANDS_PATH].map(p => ({
  path: p,
  existed: fs.existsSync(p),
  content: fs.existsSync(p) ? fs.readFileSync(p) : null,
}));

function restoreBackups() {
  for (const b of backupFiles) {
    if (b.existed) fs.writeFileSync(b.path, b.content);
    else if (fs.existsSync(b.path)) fs.unlinkSync(b.path);
  }
}

// 启动前确保从干净默认状态测试
if (fs.existsSync(SAVE_TRAINER)) fs.unlinkSync(SAVE_TRAINER);
if (fs.existsSync(SAVE_TOB)) fs.unlinkSync(SAVE_TOB);
if (fs.existsSync(SAVE_MONOPOLY)) fs.unlinkSync(SAVE_MONOPOLY);
if (fs.existsSync(SHARED_WALLET)) fs.unlinkSync(SHARED_WALLET);

const { createServer } = require('../server');

let baseUrl = '';
let passed = 0;

function req(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const u = new URL(baseUrl + urlPath);
    const r = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      headers: payload ? {
        'Content-Type': 'application/json',
        'Content-Length': payload.length,
      } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) {}
        resolve({ status: res.statusCode, text, json });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

function pUrl(origUrl) {
  return '/p/' + encodeURIComponent(origUrl);
}

async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
  console.log(`[e2e] local server started at ${baseUrl}`);

  try {
    // 保证初始为 trainer 品牌
    await req('POST', '/__set_brand', { brand: 'trainer' });
    await req('POST', '/api/gm/reset', {});

    console.log('\n[1/2] 源码精灵 (trainer) 全玩法链路测试');

    await test('面板与基础状态接口', async () => {
      const s = await req('GET', '/__status');
      assert.strictEqual(s.status, 200);
      assert.ok(s.json && typeof s.json === 'object');
      const p = await req('GET', '/__panel');
      assert.strictEqual(p.status, 200);
      assert.ok(p.text.includes('btn-gm-adv-finish'));
    });

    await test('用户信息、红点、背包、精灵列表', async () => {
      const info = await req('GET', pUrl('https://api.codemao.cn/trainer/user/get_info'));
      assert.strictEqual(info.status, 200);
      assert.strictEqual(info.json.user_id, 1000001);
      assert.strictEqual(info.json.lock_flag, false);
      const rp = await req('GET', pUrl('https://api.codemao.cn/trainer/user/redpoint'));
      assert.strictEqual(rp.json.mail, true);
      assert.strictEqual(rp.json.sign, true);
    });

    await test('精灵互动喂食加经验与官方表升级', async () => {
      const before = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/elfs'))).json.find(e => e.elf_id === 1021);
      const r = await req('POST', pUrl('https://api.codemao.cn/trainer/interact'), { elf_id: 1021 });
      assert.strictEqual(r.status, 200);
      assert.ok(r.json.exp > 0);
      assert.ok(r.json.elf_level_up.current_exp > before.exp);
      assert.ok(r.json.elf_level_up.level >= before.level);
    });

    await test('精灵进化进阶 /trainer/user/advanced_elf', async () => {
      const r = await req('POST', pUrl('https://api.codemao.cn/trainer/user/advanced_elf'), { elf_id: 1021 });
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.elf_id, 1022);
      const elfs = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/elfs'))).json;
      assert.ok(elfs.some(e => e.elf_id === 1022));
    });

    await test('更换首页展示精灵、陪答精灵、头像与皮肤', async () => {
      const r1 = await req('POST', pUrl('https://api.codemao.cn/trainer/user/set_homepage_elfs'), { elf_ids: [1012, 1152, 1162] });
      assert.strictEqual(r1.json.length, 3);
      const r2 = await req('POST', pUrl('https://api.codemao.cn/trainer/user/answer_elf'), { elf_id: 1152 });
      assert.strictEqual(r2.json, 1);
      const av = await req('GET', pUrl('https://api.codemao.cn/trainer/user/avatars'));
      assert.ok(Array.isArray(av.json.had_avatars) && av.json.had_avatars.length > 0);
      const r3 = await req('POST', pUrl('https://api.codemao.cn/trainer/user/avatar'), { id: 111012 });
      assert.strictEqual(r3.json, 1);
      const info = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/get_info'))).json;
      assert.strictEqual(info.icon, 111012);
      assert.strictEqual(info.answer_elf, 1152);
    });

    await test('探险完整闭环：派发 → GM秒完 → 领取结算(经验+奖励+推进) → 取消+清疲劳', async () => {
      const gold0 = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/get_info'))).json.gold;
      const d = await req('POST', pUrl('https://api.codemao.cn/trainer/adventure/do_adventure'), { elf_ids: [1152], checkpoint_id: 10101 });
      assert.strictEqual(d.json, 1);
      const fn = await req('POST', '/api/gm/adventure_finish_now', {});
      assert.strictEqual(fn.json.finished, 1);
      const aw = await req('POST', pUrl('https://api.codemao.cn/trainer/adventure/get_awards'), { checkpoint_id: 10101 });
      assert.ok(aw.json.award_exp > 0);
      assert.ok(aw.json.levelup_elfs.length === 1);
      assert.ok(aw.json.awards.length > 0);
      const gold1 = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/get_info'))).json.gold;
      assert.ok(gold1 > gold0);
      // 探险归来应施加官方稀有度疲劳（2/4/6h），且疲劳中不可直接派发，需按稀有度解疲劳
      const tiredDispatch = await req('POST', pUrl('https://api.codemao.cn/trainer/adventure/do_adventure'), { elf_ids: [1152], checkpoint_id: 10102 });
      assert.strictEqual(tiredDispatch.status, 400);
      const rf0 = await req('POST', pUrl('https://api.codemao.cn/trainer/adventure/reset_fatigue'), { elf_id: 1152 });
      assert.strictEqual(rf0.status, 200);
      assert.ok([100, 200, 500].includes(rf0.json.cost));

      // 测试取消与清疲劳
      await req('POST', pUrl('https://api.codemao.cn/trainer/adventure/do_adventure'), { elf_ids: [1152], checkpoint_id: 10102 });
      const c = await req('POST', pUrl('https://api.codemao.cn/trainer/adventure/cancel'), { checkpoint_id: 10102 });
      assert.strictEqual(c.json.level_adventure_elfs.length, 1);
      const rf = await req('POST', pUrl('https://api.codemao.cn/trainer/adventure/reset_fatigue'), { elf_id: 1152 });
      assert.strictEqual(typeof rf.json.gold, 'number');
    });

    await test('源码蛋培养器完整闭环：放蛋 → 加速(减1h) → GM秒孵 → 新精灵NEW与重复精灵转经验/金币', async () => {
      const r1 = await req('POST', pUrl('https://api.codemao.cn/trainer/incubated/do'), { egg_id: 202 });
      assert.strictEqual(r1.json.remain_seconds, 8 * 3600);
      const r2 = await req('POST', pUrl('https://api.codemao.cn/trainer/incubated/accelerate'), {});
      assert.ok(Math.abs(r2.json.remain_seconds - (r1.json.remain_seconds - 3600)) <= 2);
      await req('POST', '/api/gm/egg_finish_now', {});
      const r3 = await req('POST', pUrl('https://api.codemao.cn/trainer/incubated/open'), { egg_id: 202 });
      assert.ok(r3.json.rewards.length >= 1);
      const hatchedId = (r3.json.reward_elfs && r3.json.reward_elfs.length)
        ? r3.json.reward_elfs[0].elf_id
        : (r3.json.repeat_elf && r3.json.repeat_elf.repeat_elf_id);
      assert.ok(hatchedId > 0);
      const shows = (await req('GET', pUrl('https://api.codemao.cn/trainer/handbook/elf/shows'))).json;
      const hatchedGroup = Math.floor(hatchedId / 10);
      assert.ok(
        shows[String(hatchedId)] === hatchedId ||
        Object.values(shows).some(v => Math.floor(Number(v) / 10) === hatchedGroup),
        `图鉴应包含已孵出精灵或其进化形态 (${hatchedId})`
      );

      // 验证定向蛋 211 首次孵出 NEW (9012)，二次孵出走 repeat_elf（绝不误爆 NEW）
      await req('POST', pUrl('https://api.codemao.cn/trainer/redeem'), { code: 'PALACE7' });
      await req('POST', pUrl('https://api.codemao.cn/trainer/incubated/do'), { egg_id: 211 });
      await req('POST', '/api/gm/egg_finish_now', {});
      const first211 = (await req('POST', pUrl('https://api.codemao.cn/trainer/incubated/open'), { egg_id: 211 })).json;
      assert.strictEqual(first211.reward_elfs.length, 1);
      assert.strictEqual(first211.reward_elfs[0].elf_id, 9012);
      assert.strictEqual(first211.repeat_elf, null);

      await req('POST', pUrl('https://api.codemao.cn/trainer/incubated/do'), { egg_id: 211 });
      await req('POST', '/api/gm/egg_finish_now', {});
      const second211 = (await req('POST', pUrl('https://api.codemao.cn/trainer/incubated/open'), { egg_id: 211 })).json;
      assert.strictEqual(second211.reward_elfs.length, 0);
      assert.ok(second211.repeat_elf && second211.repeat_elf.repeat_elf_id === 9012);
    });

    await test('家具系统：32件官服 need_props 格式 / 5态图纸流转 / 材料校验合成 / 摆放 / GM全解锁', async () => {
      const fl = await req('GET', pUrl('https://api.codemao.cn/trainer/furniture'));
      assert.strictEqual(fl.json.length, 32, '应与官服一致仅返回 32 件可制作家具（不含初始 7011-7018）');
      const f7021 = fl.json.find(x => x.furniture_id === 7021);
      const f7045 = fl.json.find(x => x.furniture_id === 7045);
      assert.ok(f7021 && f7021.drawing_id === 6021 && Array.isArray(f7021.need_props) && f7021.need_props.length === 3);
      assert.ok(typeof f7021.need_props[0].prop_id === 'number' && typeof f7021.need_props[0].need_num === 'number' && typeof f7021.need_props[0].had_num === 'number');
      assert.strictEqual(f7021.status, 1, '默认拥有的 7021 图纸初始应为 status=1 (DID_NOT_CLICK)');
      assert.strictEqual(f7045.status, 5, '未获图纸的 7045 星期五应为 status=5 (DONT_GET_PAPER)');

      // 未获图纸时不可合成
      const badNoPaper = await req('POST', pUrl('https://api.codemao.cn/trainer/furniture/compose'), { id: 7045 });
      assert.strictEqual(badNoPaper.status, 400);

      // 使用 7021 图纸激活：状态从 1 → 3（初始积木不足 140/100/100）
      await req('POST', pUrl('https://api.codemao.cn/trainer/furniture/drawing/use'), { id: 7021 });
      const flAfterUse = (await req('GET', pUrl('https://api.codemao.cn/trainer/furniture'))).json;
      assert.strictEqual(flAfterUse.find(x => x.furniture_id === 7021).status, 3, '激活图纸后材料不足应为 status=3');

      // 补足 7021 所需 3 种积木（111/107/104）后变为 status=2 并可合成
      await req('POST', '/api/gm/set', {
        user: {
          blocks: [
            { block_id: 111, num: 200 },
            { block_id: 107, num: 200 },
            { block_id: 104, num: 200 },
          ],
        },
      });
      const flMakable = (await req('GET', pUrl('https://api.codemao.cn/trainer/furniture'))).json;
      assert.strictEqual(flMakable.find(x => x.furniture_id === 7021).status, 2, '积木足够后应为 status=2 (MAKABLE)');
      const compRes = await req('POST', pUrl('https://api.codemao.cn/trainer/furniture/compose'), { id: 7021 });
      assert.strictEqual(compRes.status, 200);
      await req('POST', pUrl('https://api.codemao.cn/trainer/furniture/choose'), { old_id: 7011, new_id: 7021 });
      const fsRes = (await req('GET', pUrl('https://api.codemao.cn/trainer/furniture/shows'))).json;
      assert.ok(fsRes.all_had_furniture.includes(7021));
      assert.ok(fsRes.shows_furniture.includes(7021));
      const flOwned = (await req('GET', pUrl('https://api.codemao.cn/trainer/furniture'))).json;
      assert.strictEqual(flOwned.find(x => x.furniture_id === 7021).status, 4, '合成后应为 status=4 (ALREADY_GOT_FURNITURE)');
      const allF = await req('POST', '/api/gm/unlock_all_furniture', {});
      assert.strictEqual(allF.json.count, 40);
    });

    await test('商店系统：拉取货架 / 解锁货架 / 购买扣金币并入包', async () => {
      const st = await req('GET', pUrl('https://api.codemao.cn/trainer/store/items'));
      assert.ok(st.json.item_store.shelves.length >= 6);
      const u = await req('POST', pUrl('https://api.codemao.cn/trainer/store/1007/unlock'), {});
      assert.strictEqual(u.json, 1);
      const b = await req('POST', pUrl('https://api.codemao.cn/trainer/store/1001/shopping'), {});
      assert.strictEqual(b.json.prop_id, 5102);
    });

    await test('每日答题：抽题 → 提交正确答案加经验 → 领取奖励入包', async () => {
      const qBank = JSON.parse(fs.readFileSync(path.join(SERVER_DIR, 'rules', 'question-bank.json'), 'utf8'));
      const ansMap = new Map(qBank.questions.map(q => [q.id, q.correct_submit_id]));
      const localBankPath = path.join(SERVER_DIR, 'rules', 'local-bank.json');
      if (fs.existsSync(localBankPath)) {
        const lb = JSON.parse(fs.readFileSync(localBankPath, 'utf8'));
        for (const q of (lb.questions || [])) ansMap.set(q.id, q.correct_submit_id);
      }
      assert.ok(qBank.questions.length >= 20);
      // 验证免费答题机会先消耗（不扣券），第二次开答才扣 1 张答题券
      const beforeInt = (await req('GET', pUrl('https://api.codemao.cn/trainer/answer/day/integral'))).json;
      const beforeTower1 = beforeInt.integrals.find(t => t.type === 1);
      assert.strictEqual(beforeTower1.free_chance, true);
      const day = await req('GET', pUrl('https://api.codemao.cn/trainer/answer/day?answer_type=1'));
      assert.strictEqual(day.json.questions.length, 5);
      const afterFreeInt = (await req('GET', pUrl('https://api.codemao.cn/trainer/answer/day/integral'))).json;
      assert.strictEqual(afterFreeInt.integrals.find(t => t.type === 1).free_chance, false);
      assert.strictEqual(afterFreeInt.answer_ticket, beforeInt.answer_ticket);
      // 下发题目不得泄露答案
      assert.strictEqual(day.json.questions[0].correct_submit_id, undefined);
      const q0 = day.json.questions.find(q => ansMap.get(q.id) !== undefined) || day.json.questions[0];
      const sub = await req('POST', pUrl('https://api.codemao.cn/trainer/answer/day'), {
        question_id: q0.id,
        choice_answer: [String(ansMap.get(q0.id))],
      });
      assert.strictEqual(sub.json.correct, true);
      assert.ok(sub.json.exp_info && sub.json.exp_info.exp > 0);
      const rew = await req('POST', pUrl('https://api.codemao.cn/trainer/answer/day/reward'), { answer_type: 1 });
      assert.ok(Array.isArray(rew.json) && rew.json.length > 0);
      // 同塔第二次开答应扣 1 张答题券
      const day2 = await req('GET', pUrl('https://api.codemao.cn/trainer/answer/day?answer_type=1'));
      assert.strictEqual(day2.status, 200);
      const afterTicketInt = (await req('GET', pUrl('https://api.codemao.cn/trainer/answer/day/integral'))).json;
      assert.strictEqual(afterTicketInt.answer_ticket, beforeInt.answer_ticket - 1);
    });

    await test('签到 / 邮件 / 兑换码 / 成语家长锁 / NPC好友家园 / 图鉴情报', async () => {
      const sr = await req('GET', pUrl('https://api.codemao.cn/trainer/user/sign/week-records'));
      assert.strictEqual(sr.json.sign_records.length, 7);
      const sg = await req('POST', pUrl('https://api.codemao.cn/trainer/user/sign'), {});
      assert.strictEqual(sg.status, 200);

      const mails = (await req('GET', pUrl('https://api.codemao.cn/trainer/mail/info'))).json;
      assert.ok(mails.length >= 1);
      const mAct = await req('POST', pUrl(`https://api.codemao.cn/trainer/mail/${mails[0].id}/${mails[0].mail_type}/active`), {});
      assert.strictEqual(mAct.json, 1);
      const mDel = await req('DELETE', pUrl('https://api.codemao.cn/trainer/mail/del'));
      assert.strictEqual(mDel.json, 1);

      const rd1 = await req('POST', pUrl('https://api.codemao.cn/trainer/redeem'), { code: 'CMTTER' });
      assert.strictEqual(rd1.status, 200);
      const rd2 = await req('POST', pUrl('https://api.codemao.cn/trainer/redeem'), { code: 'CMTTER' });
      assert.strictEqual(rd2.status, 400);

      const idm = await req('GET', pUrl('https://api.codemao.cn/trainer/user/idiom'));
      assert.ok(Array.isArray(idm.json.words));

      const idols = await req('GET', pUrl('https://api.codemao.cn/trainer/friendships/idols'));
      assert.ok(idols.json.friend_list.length >= 2);
      const fid = idols.json.friend_list[0].user_id;
      const home = await req('GET', pUrl(`https://api.codemao.cn/trainer/friendships/home?friend_id=${fid}`));
      assert.strictEqual(home.json.friend_info.user_id, fid);
      const st = await req('POST', pUrl('https://api.codemao.cn/trainer/friendships/stroke'), { elf_id: 1012, friend_id: fid });
      assert.strictEqual(st.status, 200);
      assert.ok(st.json.exp > 0);
      // 同一只好友精灵当日不可重复无限刷摸头
      const st2 = await req('POST', pUrl('https://api.codemao.cn/trainer/friendships/stroke'), { elf_id: 1012, friend_id: fid });
      assert.strictEqual(st2.status, 400);
      const acc = await req('POST', pUrl('https://api.codemao.cn/trainer/friendships/accelerate'), { user_id: fid });
      assert.ok(Array.isArray(acc.json.rewards));

      const intel = await req('GET', pUrl('https://api.codemao.cn/trainer/handbook/elf/1152/intelligence'));
      assert.ok(Array.isArray(intel.json));
      const delIntel = await req('DELETE', pUrl('https://api.codemao.cn/trainer/handbook/elf/1152/1'));
      assert.strictEqual(delIntel.json, 1);

      const full = await req('POST', '/api/gm/handbook_full', {});
      assert.strictEqual(full.json.ok, true);
      assert.ok(full.json.elves >= 100);
      // 校验一键全图鉴后背包每条进化链严格仅 1 只（不再出现同链 1/2/3 阶并存）
      const fullElfs = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/elfs'))).json;
      const lineSet = new Set();
      for (const e of fullElfs) {
        const key = e.elf_id < 9000 ? Math.floor(e.elf_id / 10) : e.elf_id;
        assert.ok(!lineSet.has(key), `背包不应出现同进化链重复精灵: ${e.elf_id}`);
        lineSet.add(key);
      }
    });

    console.log('\n[2/2] 通天塔 (tob) 私服与本地 Python 沙箱判题测试');

    await test('切换至 tob 品牌并核查脱敏用户信息与改名持久化', async () => {
      const sw = await req('POST', '/__set_brand', { brand: 'tob' });
      assert.strictEqual(sw.json.ok, true);
      await req('POST', '/api/gm/reset', {});
      const u = (await req('GET', pUrl('https://tob-api.codemao.cn/user/getuserinfo'))).json;
      assert.strictEqual(u.user_id, 1000001);
      const tUser = (await req('GET', pUrl('https://api.codemao.cn/tiger/user'))).json;
      assert.strictEqual(tUser.phone_number, '');
      const prof = (await req('GET', pUrl('https://api.codemao.cn/tiger/v3/web/accounts/profile'))).json;
      assert.strictEqual(prof.qq, '');

      await req('POST', pUrl('https://tob-api.codemao.cn/user/updatenick'), { nick: '开源测试员' });
      const u2 = (await req('GET', pUrl('https://tob-api.codemao.cn/user/getuserinfo'))).json;
      assert.strictEqual(u2.nick, '开源测试员');
    });

    await test('通天塔路线、关卡进度与单选/判断/填空/Python操作题真实判题', async () => {
      const lines = (await req('GET', pUrl('https://tob-api.codemao.cn/explore/getlines'))).json;
      assert.strictEqual(lines.lines.length, 4);
      const line0 = (await req('GET', pUrl('https://tob-api.codemao.cn/explore/getlineinfo?map_id=58'))).json;
      assert.strictEqual(line0.open_level, 1);

      // 抽题
      const lv = (await req('GET', pUrl('https://tob-api.codemao.cn/explore/getlevelinfo?map_id=58&level=1'))).json;
      assert.ok(Array.isArray(lv.question_list) && lv.question_list.length >= 1);

      // 1) 单选题判分（2093 正确答案 2）
      const cOk = (await req('POST', pUrl('https://tob-api.codemao.cn/explore/answer_choice_question'), {
        answer_choice: { question_id: 2093, answer: ['2'] },
      })).json;
      assert.strictEqual(cOk.correct, true);

      // 2) 判断题判分（2201 正确答案 2）
      const yOk = (await req('POST', pUrl('https://tob-api.codemao.cn/explore/answer_yesno_question'), {
        answer_yesno: { question_id: 2201, answer: '2' },
      })).json;
      assert.strictEqual(yOk.correct, true);

      // 3) 填空题判分（2301 正确答案 3）
      const bOk = (await req('POST', pUrl('https://tob-api.codemao.cn/explore/answer_blank_question'), {
        answer_blank: { question_id: 2301, answer: ' 3 ' },
      })).json;
      assert.strictEqual(bOk.correct, true);

      // 4) Python 操作题真实沙箱判题（2941：1 + n*(n+1)//2）
      const opBad = (await req('POST', pUrl('https://tob-api.codemao.cn/explore/run_operation_question'), {
        question_id: 2941,
        answer: 'print(999)',
      })).json;
      assert.strictEqual(opBad.correct, false);

      const opUnsafe = (await req('POST', pUrl('https://tob-api.codemao.cn/explore/run_operation_question'), {
        question_id: 2941,
        answer: 'import os\nprint(1)',
      })).json;
      assert.strictEqual(opUnsafe.correct, false);

      const opGood = (await req('POST', pUrl('https://tob-api.codemao.cn/explore/answer_operation_question'), {
        answer_operation: {
          question_id: 2941,
          answer: 'x = int(input())\nprint(1 + x * (x + 1) // 2)',
        },
      })).json;
      assert.strictEqual(opGood.correct, true);

      // 5) 结算通关：解锁第 2 关 + 发放宝箱金币
      const settle = (await req('POST', pUrl('https://tob-api.codemao.cn/explore/request_settle'), {
        map_id: 58,
        level: 1,
      })).json;
      assert.strictEqual(settle.pass, true);
      assert.strictEqual(settle.cur_level, 2);

      const line1 = (await req('GET', pUrl('https://tob-api.codemao.cn/explore/getlineinfo?map_id=58'))).json;
      assert.strictEqual(line1.open_level, 2);
      assert.strictEqual(line1.level_list[0].chest_info.gain_flag, true);
    });

    console.log('\n[3/3] 源码精灵 ↔ 通天塔无缝跨端跳转与共享钱包联动测试');

    await test('源码精灵点通天塔自动切品牌 + 刷关领晶石与源码蛋 → 穿回源码精灵实时到账', async () => {
      // 重置到干净的 trainer 初始状态（gold=99999, egg 201=3）
      await req('POST', '/__set_brand', { brand: 'trainer' });
      await req('POST', '/api/gm/reset', {});
      const t0 = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/get_info'))).json;
      const inc0 = (await req('GET', pUrl('https://api.codemao.cn/trainer/incubated/info'))).json;
      const goldBefore = t0.gold;
      const egg201Before = inc0.egg_list.find(e => e.egg_id === 201).count;

      // 1) 模拟源码精灵点击左下角「通天塔」触发 https://tob.codemao.cn/
      await req('GET', pUrl('https://tob.codemao.cn/'));
      const stTob = (await req('GET', '/__status')).json;
      assert.strictEqual(stTob.brand.id, 'tob');

      // 验证通天塔自动继承了源码精灵的晶石与源码蛋数量
      const uTob = (await req('GET', pUrl('https://tob-api.codemao.cn/user/getuserinfo'))).json;
      assert.strictEqual(uTob.gold, goldBefore);
      assert.strictEqual(uTob.eggs_info.had_gain_eggs.find(e => e.egg_id === 201).count, egg201Before);

      // 2) 在通天塔改名 + 打通第 1 关拿首通宝箱（+100 晶石 & +1 颗 201 源码蛋）
      await req('POST', pUrl('https://tob-api.codemao.cn/user/updatenick'), { nick: '双端旅者' });
      await req('GET', pUrl('https://tob-api.codemao.cn/explore/getlevelinfo?map_id=55&level=1'));
      await req('POST', pUrl('https://tob-api.codemao.cn/explore/answer_choice_question'), { answer_choice: { question_id: 2093, answer: ['2'] } });
      await req('POST', pUrl('https://tob-api.codemao.cn/explore/answer_yesno_question'), { answer_yesno: { question_id: 2201, answer: '2' } });
      await req('POST', pUrl('https://tob-api.codemao.cn/explore/answer_blank_question'), { answer_blank: { question_id: 2301, answer: '3' } });
      const settle = (await req('POST', pUrl('https://tob-api.codemao.cn/explore/request_settle'), { map_id: 55, level: 1 })).json;
      assert.strictEqual(settle.pass, true);
      assert.ok(settle.chest_info.awards.some(a => a.id === 201 && a.num === 1));

      // 3) 模拟通天塔点击回源码精灵触发 https://trainer-pc.codemao.cn/?source=babel
      await req('GET', pUrl('https://trainer-pc.codemao.cn/?source=babel'));
      const stTrainer = (await req('GET', '/__status')).json;
      assert.strictEqual(stTrainer.brand.id, 'trainer');

      // 验证源码精灵实时到账 +100 晶石、+1 颗 201 蛋、且昵称同步，同时触发原版 tob_mail (mail_type=8) 自动弹窗且绝不双发
      const rpTob = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/redpoint'))).json;
      assert.strictEqual(rpTob.tob_mail, true, '通天塔首通宝箱回源码精灵应触发 redpoint.tob_mail=true');
      const tobPopup = (await req('POST', pUrl('https://api.codemao.cn/trainer/mail/active_all'), { mail_type: 8 })).json;
      assert.ok(tobPopup.some(x => x.id === 800 && x.num === 100), '通天塔自动领弹窗应包含 100 晶石');
      assert.ok(tobPopup.some(x => x.id === 201 && x.num === 1), '通天塔自动领弹窗应包含 201 源码蛋');
      const rpTobAfter = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/redpoint'))).json;
      assert.strictEqual(rpTobAfter.tob_mail, false);

      const t1 = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/get_info'))).json;
      const inc1 = (await req('GET', pUrl('https://api.codemao.cn/trainer/incubated/info'))).json;
      assert.strictEqual(t1.gold, goldBefore + 100, 'tob_mail 自动领不得双倍加晶石');
      assert.strictEqual(t1.nick, '双端旅者');
      assert.strictEqual(inc1.egg_list.find(e => e.egg_id === 201).count, egg201Before + 1, 'tob_mail 自动领不得双倍加蛋');
    });

    console.log('\n[4/5] 源码大富翁（51 格官服原版棋盘）与源码精灵背包/孵蛋联动测试');

    await test('大富翁 51 格官服原版棋盘：踩中积木/答题券/源码蛋实时同步入源码精灵背包与培养器', async () => {
      await req('POST', '/__set_brand', { brand: 'trainer' });
      await req('POST', '/api/gm/reset', {});
      const pageRes = await req('GET', '/__monopoly');
      assert.strictEqual(pageRes.status, 200);
      assert.ok((pageRes.text || pageRes.raw || '').includes('源码大富翁'));

      // 兼容官服原生 4 接口（对齐 octopus-client 实采 51 格棋盘：START + 50 格）
      const act = (await req('GET', '/v2/activity-chess/activities/current')).json;
      assert.strictEqual(act.code, 0);
      assert.ok(typeof act.data.now === 'number' && act.data.end_time > act.data.now);
      const board0 = (await req('GET', '/v2/activity-chess/boards/users')).json;
      assert.strictEqual(board0.code, 0);
      assert.strictEqual(board0.data.boardIndex, 0);
      assert.strictEqual(board0.data.board.length, 51, '官服原版棋盘应为 51 格（起点 + 50 格）');
      assert.strictEqual(board0.data.board[0].square_type, 'START');
      assert.strictEqual(board0.data.board[0].is_gained, false, '起点出发 GO! 不应盖已领取印章');
      assert.strictEqual(board0.data.board[1].gift.name, '控制积木');
      assert.ok(board0.data.board[1].gift.preview_url.includes('codemaster-teaching-material.codemao.cn'));
      assert.strictEqual(board0.data.board[50].gift.id, 21, '第 50 格终点应为专属源码蛋');
      assert.strictEqual(board0.data.board[50].gift.itemId, 213, '第 1 轮终点应为官服当期故宫神兽【鹿】(egg 213)');
      const iconRes = await req('GET', '/__monopoly_icon/211.png');
      assert.strictEqual(iconRes.status, 200);
      assert.ok((iconRes.raw || iconRes.text || '').includes('PNG'), '官方裁剪图应返回有效 PNG 数据');
      const octoProf = await req('GET', pUrl('https://api.codemao.cn/tiger/v3/web/accounts/profile'));
      assert.strictEqual(octoProf.status, 200);
      assert.strictEqual(octoProf.json.id, 1000001);

      const blocksBefore = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/blocks'))).json;
      const b102Before = (blocksBefore.find(b => b.block_id === 102) || { num: 0 }).num;
      const ticketBefore = (await req('GET', pUrl('https://api.codemao.cn/trainer/answer/day/integral'))).json.answer_ticket;
      const incBefore = (await req('GET', pUrl('https://api.codemao.cn/trainer/incubated/info'))).json;
      const egg201Before = (incBefore.egg_list.find(e => e.egg_id === 201) || { count: 0 }).count;

      // 1) 掷 1 点踩中 #01 控制积木 ×10 → 实时进入源码精灵背包
      const roll1 = (await req('PATCH', '/v2/activity-chess/dices/users/roll', { point: 1 })).json;
      assert.strictEqual(roll1.code, 0);
      assert.strictEqual(roll1.data.num, 1);
      assert.strictEqual(roll1.data.boardIndex, 1);
      assert.strictEqual(roll1.data.gift.itemId, 102);

      // 2) 再掷 1 点踩中 #02 答题券 ×3 → 实时累加答题券
      const roll2 = (await req('PATCH', '/v2/activity-chess/dices/users/roll', { point: 1 })).json;
      assert.strictEqual(roll2.data.boardIndex, 2);
      assert.strictEqual(roll2.data.gift.itemId, 301);

      // 3) 再掷 2 点踩中 #04 普通源码蛋 ×1 → 实时同步培养器
      const roll3 = (await req('PATCH', '/v2/activity-chess/dices/users/roll', { point: 2 })).json;
      assert.strictEqual(roll3.data.boardIndex, 4);
      assert.strictEqual(roll3.data.gift.itemId, 201);

      // 4) 补 2 个骰子：掷 1 点踩中 #05 源码晶石 ×1000，再掷 3 点踩中 #08 星期五家具图纸 (6045)
      await req('POST', '/api/monopoly/grant_dice', { amount: 2 });
      const goldBeforeRoll = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/get_info'))).json.gold;
      const roll4 = (await req('PATCH', '/v2/activity-chess/dices/users/roll', { point: 1 })).json;
      assert.strictEqual(roll4.data.boardIndex, 5);
      assert.strictEqual(roll4.data.gift.itemId, 800);
      // 源码精灵侧先触发一次写操作（摸精灵），验证不会丢失尚未领取的跨端邮件
      await req('POST', pUrl('https://api.codemao.cn/trainer/interact'), { elf_id: 1021 });

      const roll5 = (await req('PATCH', '/v2/activity-chess/dices/users/roll', { point: 3 })).json;
      assert.strictEqual(roll5.data.boardIndex, 8);
      assert.strictEqual(roll5.data.gift.itemId, 7045);

      // 5) 模拟切回源码精灵大厅：redpoint.class_mail=true → 自动调 /mail/active_all(mail_type=1) 弹 ShowAwardLayer 并正式入包留档
      const rpClass = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/redpoint'))).json;
      assert.strictEqual(rpClass.class_mail, true, '大富翁投递奖励后应点亮 redpoint.class_mail');
      const popupAwards = (await req('POST', pUrl('https://api.codemao.cn/trainer/mail/active_all'), { mail_type: 1 })).json;
      assert.ok(popupAwards.some(a => a.id === 102 && a.num === 10), '弹窗应含控制积木×10');
      assert.ok(popupAwards.some(a => a.id === 301 && a.num === 3), '弹窗应含答题券×3');
      assert.ok(popupAwards.some(a => a.id === 201 && a.num === 1), '弹窗应含普通源码蛋×1');
      assert.ok(popupAwards.some(a => a.id === 800 && a.num === 1000), '弹窗应含源码晶石×1000');
      assert.ok(popupAwards.some(a => a.id === 6045 && a.num === 1), '弹窗应使用官服 6045 图纸 ID 渲染蓝图封面');
      const rpClassAfter = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/redpoint'))).json;
      assert.strictEqual(rpClassAfter.class_mail, false);

      // 校验邮箱留档（accepted=1，且不含内部字段）
      const mailList = (await req('GET', pUrl('https://api.codemao.cn/trainer/mail/info'))).json;
      const classMails = mailList.filter(m => m.mail_type === 1 && m.title === '定制课活动中心奖励');
      assert.ok(classMails.length >= 5 && classMails.every(m => m.accepted === 1 && m._wallet_credited_ids === undefined));

      // 校验源码精灵晶石、家具星期五、积木、答题券、源码蛋全部精准到账
      const goldAfterClaim = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/get_info'))).json.gold;
      assert.ok(goldAfterClaim >= goldBeforeRoll + 1000, '领取大富翁邮件后晶石应精准 +1000');
      const furnAfterRoll = (await req('GET', pUrl('https://api.codemao.cn/trainer/furniture'))).json;
      const fFriday = furnAfterRoll.find(x => x.furniture_id === 7045);
      assert.ok(fFriday && fFriday.status === 1 && fFriday.need_props.length === 3, '大富翁星期五图纸领完邮件后家具页应变为 status=1 且附带 3 个 need_props');

      // 查询月度奖品记录
      const rec = (await req('GET', '/v2/activity-chess/gift-records/monthly?page=1&limit=5')).json;
      assert.ok(rec.data.total >= 1);

      // 验证源码精灵侧积木、答题券、源码蛋全部真实到账
      const blocksAfter = (await req('GET', pUrl('https://api.codemao.cn/trainer/user/blocks'))).json;
      const b102After = (blocksAfter.find(b => b.block_id === 102) || { num: 0 }).num;
      assert.strictEqual(b102After, b102Before + 10, '大富翁踩中控制积木×10应实时同步入背包');
      const ticketAfter = (await req('GET', pUrl('https://api.codemao.cn/trainer/answer/day/integral'))).json.answer_ticket;
      assert.strictEqual(ticketAfter, ticketBefore + 3, '大富翁踩中答题券×3应实时累加');
      const incAfter = (await req('GET', pUrl('https://api.codemao.cn/trainer/incubated/info'))).json;
      const egg201After = (incAfter.egg_list.find(e => e.egg_id === 201) || { count: 0 }).count;
      assert.strictEqual(egg201After, egg201Before + 1, '大富翁踩中普通源码蛋应实时同步入培养器');
    });

    console.log('\n[5/5] 通天塔排位赛（官服新秀1段起步 + 博士1段解锁 219 卓越派派龟）与官网复活测试');

    await test('通天塔官网 /games/now、/tiger/tob/rank、arena-admin 离线兜底 + 排位赛官服起步与晋级博士1段赠 219 蛋', async () => {
      await req('POST', '/__set_brand', { brand: 'tob' });
      await req('POST', '/api/gm/reset', {});

      // 1) 官网复活接口全绿
      const gNow = (await req('GET', pUrl('https://tob-api.codemao.cn/games/now'))).json;
      assert.strictEqual(gNow.has_game, true);
      assert.strictEqual(gNow.game.status, 'RUNNING');
      const rank = (await req('GET', pUrl('https://api.codemao.cn/tiger/tob/rank'))).json;
      assert.ok(Array.isArray(rank.top_ten) && rank.top_ten.length >= 3);
      const acts = (await req('GET', pUrl('https://arena-admin.codemao.cn/tob/website/configs?system=activity'))).json;
      assert.ok(Array.isArray(acts) && acts.some(a => String(a.key).includes('S5')));
      const vids = (await req('GET', pUrl('https://arena-admin.codemao.cn/tob/website/resources?type=video&limit=10'))).json;
      assert.ok(Array.isArray(vids) && vids.length >= 4);

      // 2) 签到（官服克制数值：Day1 +100 晶石、Day7 普通源码蛋）/ 积分奖励 / getusercomminfo
      const ck0 = (await req('GET', pUrl('https://tob-api.codemao.cn/checkin/get_info'))).json;
      assert.strictEqual(ck0.checkin_days.length, 7);
      assert.strictEqual(ck0.checkin_days[0].award.num, 100);
      assert.strictEqual(ck0.checkin_days[6].award.name, '普通源码蛋');
      await req('POST', pUrl('https://tob-api.codemao.cn/checkin/recv_reward'), {});
      const comm = (await req('GET', pUrl('https://tob-api.codemao.cn/user/getusercomminfo'))).json;
      assert.strictEqual(typeof comm.gold, 'number');
      assert.ok(comm.gold >= 2100);
      const srInfo = (await req('GET', pUrl('https://tob-api.codemao.cn/scorereward/get_reward_info'))).json;
      assert.ok(Array.isArray(srInfo) && srInfo[0].id === 1001);

      // 3) 排位赛完整闭环：新档严格对齐官服 0 分 新秀1段 + 5 个正式赛季
      const qInfo = (await req('GET', pUrl('https://tob-api.codemao.cn/ranking_race/get_info'))).json;
      assert.strictEqual(qInfo.score, 0);
      assert.strictEqual(qInfo.segment, 'avatar_json.division_001');
      assert.strictEqual(qInfo.segment_name, '新秀1段');
      assert.strictEqual(qInfo.begin_time, 20200101);
      assert.strictEqual(qInfo.end_time, 20991231);
      assert.ok(qInfo.res_gem && qInfo.res_gem.startsWith('avatar_json.gem_'));
      assert.ok(Array.isArray(qInfo.seasons) && qInfo.seasons.length === 5);

      // 通过 GM 设为 1150 分（临近博士1段），打赢 1 局 +100 = 1250 分晋级博士1段 → 赠 219 卓越派派龟蛋
      await req('POST', '/api/gm/set_qualifier_score', { score: 1150 });
      const mRes = (await req('POST', pUrl('https://tob-api.codemao.cn/ranking_race/match'), {})).json;
      assert.ok(Array.isArray(mRes.questions) && mRes.questions.length === 5);
      await req('POST', pUrl('https://tob-api.codemao.cn/ranking_race/prepare_answer'), {});

      // 全部答对（模拟 5 题全对确保 WIN）
      for (const item of mRes.questions) {
        await req('POST', pUrl('https://tob-api.codemao.cn/ranking_race/answer_choice_question'), {
          answer_choice: { question_id: 99999999, answer: ['1'] },
        });
      }
      const qSettle = (await req('POST', pUrl('https://tob-api.codemao.cn/ranking_race/settle'), {})).json;
      assert.strictEqual(qSettle.status, 'WIN');
      assert.ok(qSettle.segment_score >= 1200, '胜局后应晋级博士1段 (>=1200)');
      assert.strictEqual(qSettle.doctor_egg_granted, true, '首次达博士1段应触发 219 卓越派派龟专属蛋奖励');

      // 切回源码精灵确认 219 卓越派派龟蛋实时到账
      await req('POST', '/__set_brand', { brand: 'trainer' });
      const inc2 = (await req('GET', pUrl('https://api.codemao.cn/trainer/incubated/info'))).json;
      const egg219 = inc2.egg_list.find(e => e.egg_id === 219);
      assert.ok(egg219 && egg219.count >= 1, '源码精灵应实时收到 219 卓越派派龟专属蛋');
    });

    console.log(`\n✅ 全部 ${passed} 组端到端测试通过！`);
  } finally {
    await new Promise(resolve => server.close(resolve));
    restoreBackups();
  }
}

run().catch((err) => {
  console.error('\n❌ 测试失败:', err);
  restoreBackups();
  process.exit(1);
});
