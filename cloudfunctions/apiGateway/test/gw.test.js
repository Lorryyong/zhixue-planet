/**
 * apiGateway 离线单测（纯逻辑，无云 SDK / 无网络 / 无 DB）：
 *   node cloudfunctions/apiGateway/test/gw.test.js
 * 覆盖：token 签发/验签/过期/篡改、__gwSig 验签与重放窗口、scrypt 哈希校验、
 *       白名单拒绝、锁定逻辑、绑定决策、账号/口令格式、转发数据清洗。
 */
const assert = require('assert')
const core = require('../gwCore.js')
const identity = require('../identity.js')

let passed = 0
function ok(name, fn) {
  fn()
  passed++
  console.log('  ✓ ' + name)
}

const TOKEN_SECRET = 'test-token-secret-0123456789abcdef'
const INTERNAL_SECRET = 'test-internal-secret-0123456789abcdef'
const NOW_MS = 1798765432000
const NOW_SEC = Math.floor(NOW_MS / 1000)

console.log('== token ==')
ok('签发后可验签，载荷含 sub/username/exp(30天)', () => {
  const { token, expiresAt } = core.signToken({ sub: 'openid_A', username: 'alice' }, TOKEN_SECRET, NOW_SEC)
  assert.strictEqual(expiresAt, NOW_SEC + 30 * 24 * 3600)
  const v = core.verifyToken(token, TOKEN_SECRET, NOW_SEC + 60)
  assert.strictEqual(v.ok, true)
  assert.strictEqual(v.payload.sub, 'openid_A')
  assert.strictEqual(v.payload.username, 'alice')
})
ok('过期 token 被拒', () => {
  const { token } = core.signToken({ sub: 'openid_A', username: 'alice' }, TOKEN_SECRET, NOW_SEC)
  const v = core.verifyToken(token, TOKEN_SECRET, NOW_SEC + 30 * 24 * 3600 + 1)
  assert.deepStrictEqual([v.ok, v.reason], [false, 'expired'])
})
ok('篡改载荷（换 sub）被拒', () => {
  const { token } = core.signToken({ sub: 'openid_A', username: 'alice' }, TOKEN_SECRET, NOW_SEC)
  const parts = token.split('.')
  const forged = Buffer.from(JSON.stringify({ sub: 'openid_VICTIM', username: 'alice', iat: NOW_SEC, exp: NOW_SEC + 999999 }))
    .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const v = core.verifyToken(parts[0] + '.' + forged + '.' + parts[2], TOKEN_SECRET, NOW_SEC)
  assert.deepStrictEqual([v.ok, v.reason], [false, 'bad-sig'])
})
ok('错密钥 / 内部密钥冒充 token 密钥被拒', () => {
  const { token } = core.signToken({ sub: 'openid_A', username: 'alice' }, TOKEN_SECRET, NOW_SEC)
  assert.strictEqual(core.verifyToken(token, 'another-secret-0123456789abcdef', NOW_SEC).ok, false)
  assert.strictEqual(core.verifyToken(token, INTERNAL_SECRET, NOW_SEC).ok, false)
})
ok('畸形 token 被拒；密钥缺失时签发抛错、验签拒绝（不降级）', () => {
  assert.strictEqual(core.verifyToken('not-a-token', TOKEN_SECRET, NOW_SEC).ok, false)
  assert.strictEqual(core.verifyToken('', TOKEN_SECRET, NOW_SEC).ok, false)
  assert.throws(() => core.signToken({ sub: 'x', username: 'y' }, '', NOW_SEC))
  assert.throws(() => core.signToken({ sub: 'x', username: 'y' }, 'short', NOW_SEC))
  const { token } = core.signToken({ sub: 'x', username: 'y' }, TOKEN_SECRET, NOW_SEC)
  assert.strictEqual(core.verifyToken(token, '', NOW_SEC).ok, false)
})

console.log('== 网关注入签名 __gwSig ==')
ok('签名后可验，返回 studentId', () => {
  const inj = identity.signGatewayIdentity('openid_A', INTERNAL_SECRET, NOW_MS)
  assert.strictEqual(identity.verifyGatewayIdentity(inj, INTERNAL_SECRET, NOW_MS + 1000), 'openid_A')
})
ok('伪造 studentId（小程序直调冒充他人）被拒', () => {
  const inj = identity.signGatewayIdentity('openid_A', INTERNAL_SECRET, NOW_MS)
  inj.__gwStudentId = 'openid_VICTIM'
  assert.strictEqual(identity.verifyGatewayIdentity(inj, INTERNAL_SECRET, NOW_MS), '')
})
ok('无签名/乱签名/错密钥被拒', () => {
  assert.strictEqual(identity.verifyGatewayIdentity({ __gwStudentId: 'openid_A' }, INTERNAL_SECRET, NOW_MS), '')
  const inj = identity.signGatewayIdentity('openid_A', INTERNAL_SECRET, NOW_MS)
  inj.__gwSig = 'deadbeef'.repeat(8)
  assert.strictEqual(identity.verifyGatewayIdentity(inj, INTERNAL_SECRET, NOW_MS), '')
  const inj2 = identity.signGatewayIdentity('openid_A', INTERNAL_SECRET, NOW_MS)
  assert.strictEqual(identity.verifyGatewayIdentity(inj2, TOKEN_SECRET, NOW_MS), '')
})
ok('重放窗口：5 分钟内有效，超窗（旧/未来）被拒', () => {
  const inj = identity.signGatewayIdentity('openid_A', INTERNAL_SECRET, NOW_MS)
  assert.strictEqual(identity.verifyGatewayIdentity(inj, INTERNAL_SECRET, NOW_MS + 5 * 60 * 1000 - 1), 'openid_A')
  assert.strictEqual(identity.verifyGatewayIdentity(inj, INTERNAL_SECRET, NOW_MS + 5 * 60 * 1000 + 1), '')
  assert.strictEqual(identity.verifyGatewayIdentity(inj, INTERNAL_SECRET, NOW_MS - 5 * 60 * 1000 - 1), '')
})
ok('密钥未配置时不信任注入身份；签发抛错', () => {
  const inj = identity.signGatewayIdentity('openid_A', INTERNAL_SECRET, NOW_MS)
  assert.strictEqual(identity.verifyGatewayIdentity(inj, '', NOW_MS), '')
  assert.throws(() => identity.signGatewayIdentity('openid_A', '', NOW_MS))
})
ok('getIdentity：无有效签名回落微信通道（离线无 openid 时为空、viaGateway=false）', () => {
  const saved = process.env.WX_OPENID
  delete process.env.WX_OPENID
  delete process.env.GW_INTERNAL_SECRET
  try {
    const forged = { __gwStudentId: 'openid_VICTIM', __gwTs: String(Date.now()), __gwSig: 'ab'.repeat(32) }
    assert.deepStrictEqual(identity.getIdentity(forged), { studentId: '', viaGateway: false, wxOpenId: '' })
    process.env.GW_INTERNAL_SECRET = INTERNAL_SECRET
    const inj = identity.signGatewayIdentity('openid_A', INTERNAL_SECRET, Date.now())
    const idn = identity.getIdentity(inj)
    assert.strictEqual(idn.studentId, 'openid_A')
    assert.strictEqual(idn.viaGateway, true)
  } finally {
    if (saved === undefined) delete process.env.WX_OPENID; else process.env.WX_OPENID = saved
    delete process.env.GW_INTERNAL_SECRET
  }
})

console.log('== scrypt 口令 ==')
ok('哈希格式 scrypt$salt$hash，正确口令通过、错误口令拒绝、两次哈希不同盐', () => {
  const h1 = core.hashPassword('correct horse 8')
  const h2 = core.hashPassword('correct horse 8')
  assert.match(h1, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/)
  assert.notStrictEqual(h1, h2)
  assert.strictEqual(core.verifyPassword('correct horse 8', h1), true)
  assert.strictEqual(core.verifyPassword('wrong password', h1), false)
  assert.strictEqual(core.verifyPassword('correct horse 8', 'not-a-hash'), false)
  assert.strictEqual(core.verifyPassword('', h1), false)
})

console.log('== 账号/口令格式 ==')
ok('账号转小写、格式校验', () => {
  assert.deepStrictEqual(core.validateUsername(' Alice_01 '), { ok: true, username: 'alice_01', message: '' })
  assert.strictEqual(core.validateUsername('ab').ok, false)
  assert.strictEqual(core.validateUsername('_alice').ok, false)
  assert.strictEqual(core.validateUsername('alice!').ok, false)
  assert.strictEqual(core.validateUsername('小明同学').ok, false)
  assert.strictEqual(core.validateUsername('a'.repeat(33)).ok, false)
})
ok('口令长度校验', () => {
  assert.strictEqual(core.validatePassword('1234567').ok, false)
  assert.strictEqual(core.validatePassword('12345678').ok, true)
  assert.strictEqual(core.validatePassword('x'.repeat(129)).ok, false)
})

console.log('== 登录锁定 ==')
ok('失败计数递增，第 5 次锁定 15 分钟并清零计数', () => {
  let st = core.nextFailState(0, NOW_MS)
  assert.deepStrictEqual([st.fail_count, st.locked], [1, false])
  st = core.nextFailState(3, NOW_MS)
  assert.deepStrictEqual([st.fail_count, st.locked], [4, false])
  st = core.nextFailState(4, NOW_MS)
  assert.strictEqual(st.locked, true)
  assert.strictEqual(st.fail_count, 0)
  assert.strictEqual(new Date(st.locked_until).getTime(), NOW_MS + 15 * 60000)
})
ok('isLocked / lockMinutesLeft', () => {
  const row = { locked_until: new Date(NOW_MS + 10 * 60000).toISOString() }
  assert.strictEqual(core.isLocked(row, NOW_MS), true)
  assert.strictEqual(core.lockMinutesLeft(row, NOW_MS), 10)
  assert.strictEqual(core.isLocked(row, NOW_MS + 10 * 60000), false)
  assert.strictEqual(core.isLocked({ locked_until: null }, NOW_MS), false)
  assert.strictEqual(core.isLocked(null, NOW_MS), false)
})

console.log('== 绑定决策 ==')
ok('insert / updatePassword / rename / claim / 抢绑拒绝', () => {
  const me = 'openid_ME', other = 'openid_OTHER'
  assert.strictEqual(core.decideBind({ openid: me, byUsername: null, byOpenid: null }).op, 'insert')
  assert.strictEqual(core.decideBind({ openid: me, byUsername: { username: 'a', openid: me }, byOpenid: { username: 'a', openid: me } }).op, 'updatePassword')
  assert.strictEqual(core.decideBind({ openid: me, byUsername: null, byOpenid: { username: 'old', openid: me } }).op, 'rename')
  assert.strictEqual(core.decideBind({ openid: me, byUsername: { username: 'a', openid: null }, byOpenid: null, passwordMatches: true }).op, 'claim')
  // 已绑他人 openid：不可抢绑（即使知道密码也不行，passwordMatches 只对未绑账号有意义）
  assert.strictEqual(core.decideBind({ openid: me, byUsername: { username: 'a', openid: other }, byOpenid: null, passwordMatches: true }).op, 'error')
  // 未绑账号密码不对：拒绝
  assert.strictEqual(core.decideBind({ openid: me, byUsername: { username: 'a', openid: null }, byOpenid: null, passwordMatches: false }).op, 'error')
  // 本人已有账号又 claim 另一个未绑账号：拒绝
  assert.strictEqual(core.decideBind({ openid: me, byUsername: { username: 'b', openid: null }, byOpenid: { username: 'a', openid: me }, passwordMatches: true }).op, 'error')
})

console.log('== 白名单 ==')
ok('学习闭环常规 action 放行（含默认动作归一化）', () => {
  const allowed = [
    ['login', ''], ['login', 'getProfile'], ['login', 'updateSettings'], ['login', 'makeupCheckin'],
    ['composeTask', ''], ['composeTask', 'sources'], ['composeTask', 'board'],
    ['submitAnswer', ''], ['submitAnswer', 'reviewQueue'], ['submitAnswer', 'setErrorType'], ['submitAnswer', 'conqueredList'],
    ['recognize', ''], ['recognize', 'extractOne'], ['recognize', 'confirm'], ['recognize', 'listSources'], ['recognize', 'importPaperPages'],
    ['farm', ''], ['farm', 'buySpaceItem'], ['parent', ''], ['parent', 'studyCard'],
    ['feedback', 'submit'], ['trackEvent', ''], ['radarData', '']
  ]
  allowed.forEach(([fn, a]) => assert.strictEqual(core.isAllowed(fn, a), true, fn + '.' + a))
  assert.strictEqual(core.normalizeAction('farm', ''), 'getFarms')
  assert.strictEqual(core.normalizeAction('parent', ''), 'getBinding')
})
ok('管理类与未知 fn/action 一律拒绝', () => {
  const denied = [
    ['importQuestions', ''], ['importQuestions', 'whoami'], ['importQuestions', 'commit'],
    ['adminAuth', 'check'], ['adminAuth', 'login'], ['adminAuth', 'setAdmin'],
    ['login', 'listUsers'], ['login', 'resetEnergy'], ['login', 'subscribeAck'],
    ['feedback', ''], ['feedback', 'list'], ['feedback', 'handle'],
    ['recognize', 'listAllSources'], ['recognize', 'promoteSourceToSystem'],
    ['aiProbe', ''], ['reminderSend', ''], ['apiGateway', 'auth.login'],
    ['login', 'noSuchAction'], ['unknownFn', ''], ['', '']
  ]
  denied.forEach(([fn, a]) => assert.strictEqual(core.isAllowed(fn, a), false, fn + '.' + a))
})

console.log('== 转发数据清洗 ==')
ok('剥离伪造身份/入口形态/管理员参数，保留业务字段且不改原对象', () => {
  const data = {
    subject: '数学', __gwStudentId: 'victim', __gwSig: 'x', __gwTs: '1',
    body: '{}', httpMethod: 'POST', headers: {}, isBase64Encoded: true,
    asSystem: true, targetStudentId: 'victim', token: 't', studentId: 'victim', openid: 'victim'
  }
  const out = core.stripForwardData(data)
  assert.deepStrictEqual(out, { subject: '数学' })
  assert.strictEqual(data.__gwStudentId, 'victim')
  assert.deepStrictEqual(core.stripForwardData(null), {})
  assert.deepStrictEqual(core.stripForwardData([1, 2]), {})
})

console.log('== 拍题直传预签名 ==')
ok('cosPresign：PUT 绑定大小/类型/临时 token，TTL 封顶 600 秒，不下发 secretKey', () => {
  const r = core.cosPresign({
    method: 'PUT', bucket: 'b-123', region: 'ap-shanghai',
    key: 'zx-uploads/openid_A/20261227/abc.jpg',
    secretId: 'AKIDTEST', secretKey: 'secret-key-test', sessionToken: 'tok123',
    headers: { 'content-length': '12345', 'content-type': 'image/jpeg' },
    ttlSeconds: 99999, nowSec: NOW_SEC
  })
  assert.ok(r.url.startsWith('https://b-123.cos.ap-shanghai.myqcloud.com/zx-uploads/openid_A/20261227/abc.jpg?'))
  assert.ok(r.url.includes('q-sign-time=' + NOW_SEC + ';' + (NOW_SEC + 600)))
  assert.ok(r.url.includes('q-header-list=content-length;content-type;host'))
  assert.ok(r.url.includes('&x-cos-security-token=tok123'))
  assert.strictEqual(r.headers['content-length'], '12345')
  assert.strictEqual(r.headers['x-cos-security-token'], undefined)
  assert.ok(!r.url.includes('secret-key-test'))
  assert.strictEqual(r.expiresAt, NOW_SEC + 600)
  const g = core.cosPresign({
    method: 'GET', bucket: 'b-123', region: 'ap-shanghai', key: 'zx-uploads/o/20261227/a.jpg',
    secretId: 'AKIDTEST', secretKey: 'secret-key-test', sessionToken: '', headers: {}, nowSec: NOW_SEC
  })
  assert.ok(g.url.includes('q-header-list=host'))
})

console.log('\n全部通过：' + passed + ' 项')
