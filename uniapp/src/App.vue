<script>
import store from './utils/store.js'
import theme from './utils/theme.js'
import auth from './utils/auth.js'
import track from './utils/track.js'
import kdict from './utils/kdict.js'
import cloud from './utils/cloud.js'
import { CLOUD_ENV } from './utils/config.js'

export default {
  onLaunch() {
    // 对照现版 app.js onLaunch：皮肤 → 埋点 → 本地种子 → 云初始化 → 预热登录 → 知识点字典
    try { theme.applySystem() } catch (e) {}
    try { track.event('app_launch', {}) } catch (e) {}
    try { store.getState() } catch (e) {}
    // #ifdef MP-WEIXIN
    // uni适配：小程序通道初始化 wx.cloud（env 与现版一致）；失败降级本地 Demo
    try {
      if (typeof wx !== 'undefined' && wx.cloud) {
        wx.cloud.init({ env: CLOUD_ENV, traceUser: true })
      }
    } catch (e) { console.warn('[拾星手账] wx.cloud 初始化失败，降级本地 Demo', e) }
    try { auth.ensureStudentId() } catch (e) {}
    // #endif
    // #ifndef MP-WEIXIN
    // uni适配：App/H5 自绘 tabBar，隐藏原生 tabBar；无 token 先去登录页（失效重登同路径）
    try { uni.hideTabBar({ animation: false }) } catch (e) {}
    if (!cloud.getToken()) {
      setTimeout(() => { try { uni.reLaunch({ url: '/pages/login/login' }) } catch (e) {} }, 50)
    } else {
      try { auth.ensureStudentId() } catch (e) {}
    }
    // #endif
    try { kdict.ALL_SUBJECTS.forEach(x => kdict.load(x)) } catch (e) {}
  },
  onHide() {
    try { track.flush() } catch (e) {}
  }
}
</script>

<style>
/* 全局样式：逐字移植 miniprogram/app.wxss（纸面+墨蓝+星金令牌/微动画工具类），
   uni适配仅此注释；无 * 通配选择器（WXSS 不支持，曾致 -80056）。 */
/* 全局样式 —— 浅色为默认，深色皮肤在 .theme-dark 作用域内覆盖变量（黑底金字） */
page {
  --brand: #1E293B;
  --brand2: #2D3D54;
  --mint: #10B981;
  --amber: #F59E0B;
  --red: #EA580C;
  --ink: #1E293B;
  --muted: #8A8578;
  --line: #E9E2D4;
  --soft: #FAF7F2;
  --card: #ffffff;
  --tag-bg: #FEF3C7;
  --shadow: rgba(30,41,59,.05);
  --gold: #F59E0B;
  --gold-lt: #FBBF24;
  --gold-deep: #D97706;
  --gold-tx: #B45309;
  --cream: #FEF3C7;
  --cream-line: #F5D98A;
  --faint: #A89E88;
  --warm: #F3EFE6;
  --em-soft: #D1FAE5;
  --em-tx: #065F46;
  --tc-soft: #FFEDD5;
  --tc-tx: #C2410C;
  background: var(--soft);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
  color: var(--ink);
}

/* 深色皮肤：黑底 + 金色字体（挂在页面根容器上，后代元素继承变量） */
.theme-dark {
  --brand: #F7D98F;
  --brand2: #E9B65F;
  --mint: #3ddbb5;
  --amber: #F7D98F;
  --red: #ff7b88;
  --ink: #F7D98F;
  --muted: #b8a472;
  --line: #3a3324;
  --soft: #000000;
  --card: #17150f;
  --tag-bg: #2b2517;
  --shadow: rgba(0,0,0,.5);
  --gold: #F7D98F;
  --gold-lt: #F7D98F;
  --gold-deep: #FBBF24;
  --gold-tx: #F7D98F;
  --cream: #3a2d12;
  --cream-line: #5a4620;
  --faint: #9C8C6A;
  --warm: #23262c;
  --em-soft: #12302a;
  --em-tx: #4fe0bd;
  --tc-soft: #32191d;
  --tc-tx: #ff9aa5;
  background: var(--soft);
  min-height: 100vh;
  color: var(--ink);
}

.wrap { padding: 24rpx 28rpx 160rpx; }
.hdr { display: flex; align-items: center; justify-content: space-between; margin: 8rpx 0 28rpx; }
.hi { font-size: 40rpx; font-weight: 800; letter-spacing: -1rpx; }
.hi .small { display: block; font-size: 22rpx; color: var(--muted); font-weight: 500; margin-top: 4rpx; }
.avatar { width: 80rpx; height: 80rpx; border-radius: 50%; background: linear-gradient(135deg, var(--brand), var(--brand2)); display: flex; align-items: center; justify-content: center; font-size: 40rpx; color: #fff; }

.card { background: var(--card); border: 2rpx solid var(--line); border-radius: 24rpx; padding: 30rpx; box-shadow: 0 4rpx 16rpx var(--shadow); margin-bottom: 24rpx; }
.tag { display: inline-block; font-size: 22rpx; padding: 6rpx 18rpx; border-radius: 14rpx; background: var(--tag-bg); color: var(--gold-tx); font-weight: 600; }
.tag.g { background: var(--em-soft); color: var(--em-tx); }
.tag.y { background: var(--cream); color: var(--gold-tx); }
.tag.r { background: var(--tc-soft); color: var(--tc-tx); }
.sec-t { font-size: 28rpx; font-weight: 800; margin: 8rpx 0 22rpx; }
.btn { border: none; border-radius: 26rpx; padding: 26rpx 36rpx; font-size: 30rpx; font-weight: 700; color: #FFF8EA; background: linear-gradient(90deg, var(--brand), var(--brand2)); width: 100%; box-shadow: 0 10rpx 28rpx var(--shadow); }
.btn.ghost { background: var(--tag-bg); color: var(--gold-tx); box-shadow: none; }
.btn.mini { width: auto; padding: 16rpx 28rpx; font-size: 24rpx; }
.hint { font-size: 22rpx; color: var(--muted); text-align: center; margin-top: 14rpx; line-height: 1.6; }

/* 深色下按钮金色渐变需深色文字才清晰 */
.theme-dark .btn { color: #1a1408; }

/* ================================================================
   微动画令牌与工具类（《智学星球微动画方案》§四，全应用统一，禁止各页自创时长）
   时长：压入 120ms / 回弹 220ms / 关闭 180ms / 入场·展开·滑动 240–280ms / 庆祝 ≤500ms
   缓动：弹簧 cubic-bezier(0.34,1.56,0.64,1) / 出 cubic-bezier(0.22,0.61,0.36,1)
         标准 cubic-bezier(0.65,0,0.35,1)
   守则：只动 transform/opacity（进度条 width、骨架 background-position 为已声明例外）；
   动画可打断、不阻塞操作；时长字面值写进工具类（旧基础库 var() 在 transition 简写里不稳）。
   ================================================================ */

/* P0-1 按压 & 回弹：按下 120ms 快速压入，松手 220ms 弹簧回弹（轻微过冲）。
   :active 两段式——:active 规则里改 duration/timing 实现「压入快、回弹弹」。 */
.pressable { transition: transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1); }
.pressable:active { transform: scale(0.96); transition: transform 120ms ease-out; }
.pressable-sm { transition: transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1); }
.pressable-sm:active { transform: scale(0.98); transition: transform 120ms ease-out; }
.pressable-lg { transition: transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1); }
.pressable-lg:active { transform: scale(0.94); transition: transform 120ms ease-out; }
/* 全局 .btn 同享按压两段（原生 button 另配 hover-class="press-hover" 兜底同帧缩放） */
.btn { transition: transform 220ms cubic-bezier(0.34, 1.56, 0.64, 1); }
.btn:active { transform: scale(0.96); transition: transform 120ms ease-out; }
.press-hover { transform: scale(0.96); }

/* P0-2 页面内容入场：260ms 淡入 + 上移 14rpx，仅首次显示（tab 页节点常驻、切回不重播） */
.page-in { animation: pageIn 260ms cubic-bezier(0.22, 0.61, 0.36, 1) both; }
@keyframes pageIn { from { opacity: 0; transform: translateY(14rpx); } to { opacity: 1; transform: none; } }
/* 卡片阶梯：父容器挂 .stagger，子卡依次 +40ms，封顶第 6 张 */
.stagger > view { animation: pageIn 260ms cubic-bezier(0.22, 0.61, 0.36, 1) both; }
.stagger > view:nth-child(2) { animation-delay: 40ms; }
.stagger > view:nth-child(3) { animation-delay: 80ms; }
.stagger > view:nth-child(4) { animation-delay: 120ms; }
.stagger > view:nth-child(5) { animation-delay: 160ms; }
.stagger > view:nth-child(n+6) { animation-delay: 200ms; }

/* P1-6 列表项阶梯入场：单项 240ms，delay 由行内 style 给（每项 +40ms、封顶第 8 项 280ms） */
.li-in { animation: liIn 240ms cubic-bezier(0.22, 0.61, 0.36, 1) both; }
@keyframes liIn { from { opacity: 0; transform: translateY(16rpx); } to { opacity: 1; transform: none; } }

/* P0-3 弹层进出：遮罩淡入 200ms / 淡出 180ms；底部 sheet 滑入 300ms「出」曲线 / 滑出 180ms；
   居中弹窗 scale .96 淡入 200ms / 反向 180ms。关闭走 utils/motion.closeSheet 先播后卸。 */
.mask-in { animation: maskIn 200ms ease-out both; }
.mask-out { animation: maskOut 180ms ease-in both; }
@keyframes maskIn { from { opacity: 0; } to { opacity: 1; } }
@keyframes maskOut { from { opacity: 1; } to { opacity: 0; } }
.sheet-in { animation: sheetIn 300ms cubic-bezier(0.22, 0.61, 0.36, 1) both; }
.sheet-out { animation: sheetOut 180ms ease-in both; }
@keyframes sheetIn { from { transform: translateY(100%); } to { transform: translateY(0); } }
@keyframes sheetOut { from { transform: translateY(0); } to { transform: translateY(100%); } }
.dlg-in { animation: dlgIn 200ms cubic-bezier(0.22, 0.61, 0.36, 1) both; }
.dlg-out { animation: dlgOut 180ms ease-in both; }
@keyframes dlgIn { from { opacity: 0; transform: scale(0.96); } to { opacity: 1; transform: scale(1); } }
@keyframes dlgOut { from { opacity: 1; transform: scale(1); } to { opacity: 0; transform: scale(0.96); } }

/* P1-7 骨架屏微光：与真实布局同形的暖灰块 + 暖金微光斜扫 1.2s 循环
   （background-position 动画是已声明的例外：单元素、低频、块数少） */
.skel { position: relative; overflow: hidden; background: var(--line); border-radius: 16rpx; }
.skel::after { content: ""; position: absolute; left: 0; top: 0; right: 0; bottom: 0;
  background: linear-gradient(100deg, transparent 30%, rgba(245, 158, 11, .13) 50%, transparent 70%);
  background-size: 220% 100%; animation: skelShine 1.2s linear infinite; }
@keyframes skelShine { from { background-position: 180% 0; } to { background-position: -80% 0; } }
.theme-dark .skel::after { background: linear-gradient(100deg, transparent 30%, rgba(247, 217, 143, .12) 50%, transparent 70%); background-size: 220% 100%; }

/* P2-2 完成页结算行阶梯入场：每行 +60ms */
.fin-in > view { animation: pageIn 260ms cubic-bezier(0.22, 0.61, 0.36, 1) both; }
.fin-in > view:nth-child(2) { animation-delay: 60ms; }
.fin-in > view:nth-child(3) { animation-delay: 120ms; }
.fin-in > view:nth-child(4) { animation-delay: 180ms; }
.fin-in > view:nth-child(n+5) { animation-delay: 240ms; }

/* P2-4 减少动态：根容器挂 .reduce-motion 后，作用域内全部动画/过渡直切
   （WXSS 的 prefers-reduced-motion 在微信端不可靠，走设置开关兜底） */
.reduce-motion view, .reduce-motion text, .reduce-motion image, .reduce-motion button {
  animation-duration: 0.01ms !important; animation-delay: 0ms !important;
  animation-iteration-count: 1 !important;
  transition-duration: 0.01ms !important; transition-delay: 0ms !important;
}

</style>
