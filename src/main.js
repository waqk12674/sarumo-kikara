// 起動・ループ・画面の切り替え・HUD・?debug=1 の調整パネル
import { G, cfg, P, T, CAT, DEBUG, GOD, newRand, pop, ga } from "./state.js";
import { now } from "./util.js";
import { TRUNK_X, GROUND_Y, buildTree, stepTree } from "./tree.js";
import { TYPES, loadMonkeys, applyScale, randType } from "./monkeys.js";
import { autoGrab, separate, groups, release } from "./grab.js";
import { computeLoads, stepGrip } from "./grip.js";
import { stepWind, setWindBanner } from "./wind.js";
import { resize, fitCam } from "./camera.js";
import { updateNext, dropHeldSilently, clearInput } from "./input.js";
import { drawScene } from "./render.js";
import { finish, takeSnap, showGeniee, genieeHead } from "./result.js";
import { loadSounds, play, holdSound } from "./audio.js";
import { rankBusy } from "./ranking.js";
const { Engine, Bodies, Body, Composite, Events, Vector } = Matter;

const cv = document.getElementById("cv"), ctx = cv.getContext("2d");
const howto = document.getElementById("howto");

// 属性の文言（画面の本文は index.html に日英を並べてあり、<html lang> と違うほうを CSS で隠す）
for (const [id, name, text] of [["cv", "aria-label", T.A11Y_CANVAS], ["nextBox", "aria-label", T.A11Y_NEXT],
  ["rankName", "placeholder", T.NAME_PH], ["rankName", "aria-label", T.NAME_LABEL], ["cardImg", "alt", T.IMG_ALT]])
  document.getElementById(id).setAttribute(name, text);

// ---------- 世界をつくる ----------
function init() {
  G.rand = newRand();
  applyScale(P.SIZE);
  const engine = Engine.create();
  engine.positionIterations = 10; engine.velocityIterations = 8; engine.constraintIterations = 8;
  G.engine = engine; G.world = engine.world;
  G.ground = Bodies.rectangle(TRUNK_X, GROUND_Y + 40, 8000, 80, { isStatic: true, label: "ground", friction: 1, collisionFilter: { category: CAT.G, mask: CAT.M } });
  Composite.add(G.world, G.ground);
  buildTree();
  // 1匹でも地面にふれたら終わり（つながったままふれてもアウト）
  Events.on(engine, "collisionStart", (e) => {
    if (G.state !== "play" || GOD) return;
    for (const p of e.pairs) {
      const A = p.bodyA.parent, B = p.bodyB.parent;
      const m = A === G.ground ? B.monkey : B === G.ground ? A.monkey : null;
      if (m && !m.held) { gameOver(m); break; }
    }
  });
  Object.assign(G, {
    monkeys: [], held: null, state: "play", gaStarted: false, canSpawnAt: now() + 200, simT: 0, firstGrabAt: 0,
    pops: [], rings: [], sparks: [], flash: null, score: 0, best: null, recentGroups: [], shake: 0, dragging: false,
    wind: { w: 0, dir: 1, start: 0, dur: 0, str: 0, next: Infinity, warned: false, phase: 0 }, lastType: null,
  });
  clearInput(); setWindBanner("");
  G.nextType = randType(); updateNext(); updateHud();
  document.getElementById("result").hidden = true;
  fitCam(true);
}

// ---------- 進行 ----------
function step() {
  G.simT += 1 / 60;
  stepTree(computeLoads());
  stepWind();
  stepGrip();
  separate();
  // たぐり寄せ：つなぎ目を少しずつ縮める
  for (const m of G.monkeys) for (const g of m.grabs) if (g && g.c.length > 0) g.c.length = Math.max(cfg.GRAB.MIN_LEN, g.c.length - cfg.GRAB.PULL_STEP);
  Engine.update(G.engine, 1000 / 60);
  // 暴れ防止の上限
  const C = cfg.GRAB;
  for (const m of G.monkeys) {
    if (m.held) continue;
    const b = m.body;
    if (Math.abs(b.angularVelocity) > C.MAX_SPIN) Body.setAngularVelocity(b, Math.sign(b.angularVelocity) * C.MAX_SPIN);
    if (b.speed > C.MAX_SPEED) Body.setVelocity(b, Vector.mult(b.velocity, C.MAX_SPEED / b.speed));
  }
  if (G.state === "play") autoGrab();
}
function gameOver(m) {
  G.finalCount = groups().onTree;
  G.state = "over"; G.overAt = now(); G.engine.timing.timeScale = cfg.END.SLOW;
  if (G.held) dropHeldSilently();
  G.dragging = false;
  pop(m.body.position.x, m.body.position.y - 50, T.POP_POTO, 40, true);
  play("thud");
}

// 右上の札：「スコア ○点」と「群れ ○匹」（木につながっている、いちばん大きな群れ）
function updateHud() {
  document.getElementById("cnt").textContent = G.score;
  document.getElementById("cntSub").textContent = groups().bestOn;
}

// もう一度・やり直す：ふだんはページ内でやり直す。広告の帯を出したページ（G.bandH>0。手元の空の帯も）だけは読み直し、
// 帯を外して遊び方を出さずに始める（skk_autostart の印。sessionStorage が使えなければ遊び方から）
function restart() {
  ga("game_retry");
  if (!G.bandH) { init(); return; }
  try { sessionStorage.setItem("skk_autostart", "1"); sessionStorage.setItem("skk_keepboard", "1"); } catch {}
  location.reload();
}
document.getElementById("resetBtn").addEventListener("click", restart); // プレイ中の「やり直す」は今までどおり（数えない・リワードにしない）
// 結果画面の「もう一度」：動画リワードの回（rewardTurn）は動画を出し、見終わって閉じたら数を0に戻して読み直し、遊び方を出さずにすぐ始める（initReward の closed）。
// 動画を出さない回は今までどおり restart（数を1つ増やすだけ）。Enter キーは「もう一度」にフォーカスがあるときだけ、ボタンの click としてここに来る
const againBtn = document.getElementById("again");
againBtn.addEventListener("click", () => {
  if (rw.leaving) return; // 読み直しを待っている間（登録の送信待ち）は重ねて押さない
  if (rewardTurn()) { showReward(); return; }
  if (rw.showing && performance.now() - rw.showing < 5000) return; // 動画を出した直後は重ねて押さない
  if (rw.showing) { rw.showing = 0; holdSound(false); } // 出してから5秒たっても閉じた知らせがない（動画が出なかった）ときは、音を戻してそのまま始める
  setRetry(retryN + 1);
  restart();
});

/* ---------- リワード動画（ジーニーの WEB 動画リワード。2026-12-02 運営者、設定は index.html の ADS.reward・ADS.rewardEvery。手本は man-on-the-rock） ----------
   ページを開いたときに1本読み（loadAllParallely）、動画を出す回（rewardTurn）で読めている（loaded）ときだけ「もう一度」を2行（.reward「(5秒広告を表示)」）にする。
   動画を出す回：前に動画を見終わってから、ふつうの「もう一度」を ADS.rewardEvery - 1 回以上押したあと（3 なら3回目）。
   その回に読めていなければふつうの回にし、次の「もう一度」に持ち越す（4回目以降に読めていればその回に出す。2026-12-08）。
   押すと動画を出し（display）、見終わって閉じたら（closed の isRewarded）数を0に戻して読み直し、遊び方を出さずにすぐ始める（skk_autostart。次の動画も開き直したページで読む）。
   ふつうの回は今までどおり数を1つ増やして restart。
   ランキングは sessionStorage の skk_board で持ち越す（読み直しで API を呼ばない。src/ranking.js）。登録を送っている間（rankBusy）は送り終わるまで（5秒まで）読み直さない（reloadStart）。
   途中で閉じたら retry() で読み直し、結果画面のまま（数は変えず、次に押したときも動画の回）。読めない（timeout・スクリプトが読めない）回・動画を出さない回は今までどおりの「もう一度」で、広告がなくても遊べなくはしない。
   動画を出してから5秒たっても閉じた知らせがなく、もう一度押されたら、そのまま始める（5秒以内は何もしない。あとから閉じた知らせが来ても読み直さない）。動画の間は音を止める（holdSound）。
   読み込みが時間切れ（timeout）になったら、20秒・60秒・180秒後に retry() で読み直す（1ページで最大3回。タブが表に出ているときだけ。rwRetry）。
   手元・?adtest=1（ADS.dry）・?debug=1（DEBUG）、?noads=1・Cookie・waqk.jp 以外（ADS.reward が false）では読まない。GA4 に reward_show・reward_done・reward_close・reward_timeout
   reward_loaded・reward_timeout に n（0 が最初の読み込み、1〜3 が何回目の読み直しのあとか）。ジーニーの head タグが読めなかったら reward_error。 */
const rw = { ready: false, showing: 0, granted: false, leaving: false, n: 0, timer: 0, wait: false };
// skk_retry_n：前に動画を見終わってから、ふつうの「もう一度」を押した回数（タブを閉じるまで。読み直しをまたいで持ち越す）
let retryN = 0;
try { retryN = +sessionStorage.getItem("skk_retry_n") || 0; } catch {}
function setRetry(n) { retryN = n; try { sessionStorage.setItem("skk_retry_n", String(retryN)); } catch {} syncAgain(); }
const rewardTurn = () => rw.ready && !rw.showing && retryN >= Math.max(1, ADS.rewardEvery || 1) - 1;
const syncAgain = () => againBtn.classList.toggle("reward", rewardTurn());
const gnReward = (fn) => { window.gn_wrapper_queue = window.gn_wrapper_queue ?? []; window.gn_wrapper_queue.push(() => window.gnsrwdmod.cmd.push(fn)); };
// 読み直して、起動したら遊び方を出さずにすぐ始める（sessionStorage の skk_autostart。帯を出したページの restart と同じ印）。before は読み直す直前に呼ぶ（数を0に戻す・GA4）
const afterSend = (fn, t0 = Date.now()) => (rankBusy() && Date.now() - t0 < 5000 ? setTimeout(() => afterSend(fn, t0), 100) : fn());
function reloadStart(before) {
  rw.leaving = true;
  afterSend(() => { if (before) before(); try { sessionStorage.setItem("skk_autostart", "1"); sessionStorage.setItem("skk_keepboard", "1"); } catch {} location.reload(); });
}
function initReward() {
  if (!ADS.reward || ADS.dry || ADS.failed || DEBUG) return;
  genieeHead().addEventListener("error", () => { rw.ready = false; syncAgain(); ga("reward_error"); });
  document.addEventListener("visibilitychange", rwRetry);
  gnReward(() => window.gnsrwdmod.loadAllParallely({
    rewarded: () => { rw.granted = true; },
    loaded: () => { rw.ready = true; syncAgain(); ga("reward_loaded", { n: rw.n }); },
    closed: (payload) => {
      const wasShowing = rw.showing; rw.showing = 0;
      if (payload?.isRewarded || rw.granted) {
        ga("reward_done");
        // 5秒の逃げ道で先に次のプレイを始めていたら、読み直さない（数はもう数えた）
        if (!wasShowing || document.getElementById("result").hidden) { holdSound(false); return; }
        // イベントの中で直接ページを移さない（ジーニーの注意書き）。遊び方を飛ばす印は読み直す直前に置く
        setTimeout(() => reloadStart(() => { setRetry(0); ga("game_retry", { via: "reward" }); }), 0);
      } else {
        ga("reward_close");
        holdSound(false);
        syncAgain();
        window.gnsrwdmod.retry();
      }
    },
    timeout: () => { rw.ready = false; syncAgain(); ga("reward_timeout", { n: rw.n }); rwSchedule(); },
  }));
}
// 時間切れのあとの読み直し：RW_WAIT[rw.n] 秒後に rwRetry。1ページで最大3回（4回目は読まない）
const RW_WAIT = [20, 60, 180];
function rwSchedule() {
  if (rw.timer || rw.wait || rw.n >= RW_WAIT.length) return;
  rw.timer = setTimeout(() => { rw.timer = 0; rw.wait = true; rwRetry(); }, RW_WAIT[rw.n] * 1000);
}
function rwRetry() {
  if (!rw.wait || rw.leaving) return;
  if (rw.showing || rw.ready) { rw.wait = false; return; } // 動画の途中（閉じたあとの retry() に任せる）・もう読めている：読み直さない
  if (document.visibilityState !== "visible") return; // 裏にある間は待ち、表に戻ったとき（visibilitychange）に続ける
  rw.wait = false; rw.n++;
  gnReward(() => window.gnsrwdmod.retry());
}
function showReward() {
  rw.showing = performance.now(); rw.granted = false; rw.ready = false; syncAgain();
  holdSound(true); // 動画の音と重ねない（見終わったら読み直す。途中で閉じたら closed で戻す）
  ga("reward_show");
  gnReward(() => window.gnsrwdmod.display());
}
initReward();

// ---------- ?debug=1：調整パネルと数値表示 ----------
const dbgInfo = document.getElementById("dbgInfo");
if (DEBUG) {
  const tune = document.getElementById("tune"), tuneBtn = document.getElementById("tuneBtn");
  tuneBtn.hidden = false; dbgInfo.hidden = false;
  const closeTune = () => { tune.hidden = true; tuneBtn.setAttribute("aria-expanded", "false"); };
  tuneBtn.addEventListener("click", () => { tune.hidden = !tune.hidden; tuneBtn.setAttribute("aria-expanded", String(!tune.hidden)); });
  cv.addEventListener("pointerdown", closeTune);
  document.getElementById("nextBox").addEventListener("pointerdown", closeTune);
  for (const el of tune.querySelectorAll("input[type=range]")) {
    const key = el.dataset.key, out = el.parentElement.querySelector("output");
    const show = () => { out.textContent = (+P[key]).toFixed(el.step < 1 ? 1 : 0); };
    el.value = P[key]; show();
    el.addEventListener("input", () => { P[key] = +el.value; show(); });
  }
  // コンソールから試すための入り口
  window.__saru = { G, P, TYPES, step: (n) => { for (let k = 0; k < n; k++) step(); }, release };
  // キー 9：すぐ結果画面を出す（画面の確認用。ランキングは取得だけで登録しない）
  addEventListener("keydown", (e) => {
    if (e.key !== "9" || G.state !== "play") return;
    if (howto.open) howto.close();
    G.finalCount = groups().onTree; finish();
  });
}
function updateDebug() {
  const worst = G.monkeys.reduce((a, m) => Math.max(a, m.strain || 0), 0);
  dbgInfo.textContent = `t ${G.simT.toFixed(1)}s  サル ${G.monkeys.length}  最大負担 ${worst.toFixed(2)}\n風 ${G.wind.w.toFixed(3)}  次の風 ${G.wind.next === Infinity ? "-" : (G.wind.next - G.simT).toFixed(1) + "s"}  幹 ${G.tr.U.toFixed(1)}`;
}

// ---------- ループ ----------
let last = now(), acc = 0, hudTimer = 0, lastSnap = 0;
function frame(tn) {
  const dt = Math.min(50, tn - last);
  last = tn;
  if (G.state !== "result" && !G.paused) {
    acc += dt;
    while (acc >= 1000 / 60) { step(); acc -= 1000 / 60; }
    if (G.state === "play") {
      if (tn - lastSnap > cfg.END.SNAP_EVERY * 1000) { lastSnap = tn; takeSnap(); }
      if (tn - hudTimer > 200) { hudTimer = tn; updateHud(); if (DEBUG) updateDebug(); }
    } else if (G.state === "over" && tn - G.overAt > cfg.END.RESULT_DELAY * 1000) finish();
  }
  fitCam(false);
  G.shake *= 0.86;
  const sx = (Math.random() - 0.5) * G.shake, sy = (Math.random() - 0.5) * G.shake, v = G.view, d = G.dpr;
  drawScene(ctx, cv.width, cv.height, v.s * d, (v.ox + sx) * d, (v.oy - G.bandH + sy) * d, { fx: true, held: true }); // 帯の下に縮めた画面は、上側を切る（camera.js の resize）
  requestAnimationFrame(frame);
}

document.getElementById("howtoGo").addEventListener("click", () => howto.close());
document.getElementById("howtoRank").addEventListener("click", () => document.getElementById("rankBtn").click()); // 遊び方の上に重ねて開く
howto.addEventListener("close", () => { G.paused = false; });

// ---------- 起動 ----------
const boot = document.getElementById("boot");
loadSounds();
loadMonkeys().then(() => {
  boot.remove();
  init(); resize();
  addEventListener("resize", resize);
  showGeniee(); // ジーニーのオーバーレイ（広告の高さを測って resize し直すので、init のあと）
  // 遊び方を出して、「はじめる」まで止めておく（そのタップで環境音も鳴りはじめる）。
  // 帯を出したページの「もう一度」・リワード動画を見終わったあと（reloadStart）に読み直したときは出さずに始める（音は最初のタップで鳴りはじめる。audio.js）
  let auto = false;
  try { auto = sessionStorage.getItem("skk_autostart") === "1"; sessionStorage.removeItem("skk_autostart"); } catch {}
  if (!auto) { G.paused = true; howto.showModal(); }
  requestAnimationFrame(frame);
}, (err) => {
  console.error(err);
  boot.textContent = T.BOOT_FAIL;
});
