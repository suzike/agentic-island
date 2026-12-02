// 通用事件格式化：任意 JSON → type/subject；路径只读、不 eval、拒绝原型键。
import assert from 'node:assert/strict'
import { formatEventPayload, normalizeEventFormatMapping, readJsonPath } from '../src/shared/event-format.ts'

let failed = 0
const ok = (cond: boolean, label: string): void => {
  if (cond) console.log(`  ✓ ${label}`)
  else { console.error(`  ❌ ${label}`); failed++ }
}

const payload = JSON.stringify({
  event: { type: 'order.paid', id: '#1287', event_id: 'evt-1001' },
  data: [{ kind: 'refund.created', subject: 42 }],
  nested: { a: { b: 'deep' } }
})

ok(readJsonPath({ a: { b: 2 } }, 'a.b') === 2, '点路径读取')
ok(readJsonPath({ data: [{ x: 'v' }] }, 'data[0].x') === 'v', '数组下标路径')
ok(readJsonPath({ a: 1 }, '__proto__') === undefined, '拒绝原型键')
ok(readJsonPath({ a: 1 }, 'a.__proto__') === undefined, '嵌套原型键也拒绝')
ok(readJsonPath({ a: 1 }, 'a.toString') === undefined, '不读原型链属性')

const a = formatEventPayload(payload, { typePath: 'event.type', subjectPath: 'event.id' })
ok(a.ok && a.event.type === 'order.paid' && a.event.subject === '#1287', '格式化 event.type/event.id')
ok(a.ok && a.event.id === undefined, '未声明 idPath 时不传事件 id')
const withId = formatEventPayload(payload, { typePath: 'event.type', subjectPath: 'event.id', idPath: 'event.event_id' })
ok(withId.ok && withId.event.id === 'evt-1001', '格式化事件 id 用于中台去重')
const badId = formatEventPayload(JSON.stringify({ event: { type: 'x', eid: 'a'.repeat(201) } }), { typePath: 'event.type', idPath: 'event.eid' })
ok(!badId.ok && /事件 id/.test(badId.error), '过长事件 id 报错')
const b = formatEventPayload(payload, { typePath: 'data[0].kind', subjectPath: 'data[0].subject' })
ok(b.ok && b.event.type === 'refund.created' && b.event.subject === '42', '数字对象转字符串')
ok(formatEventPayload('\uFEFF' + payload, { typePath: 'event.type' }).ok, '容忍 UTF-8 BOM')
const c = formatEventPayload(payload, { typeLiteral: 'custom.event', subjectPath: 'nested.a.b' })
ok(c.ok && c.event.type === 'custom.event' && c.event.subject === 'deep', '固定类型优先')
const missing = formatEventPayload(payload, { typePath: 'no.such.path' })
ok(!missing.ok && /类型为空/.test(missing.error), '缺失类型报人话错误')
ok(!formatEventPayload('', { typePath: 'x' }).ok, '空载荷拒绝')
ok(!formatEventPayload('{bad', { typePath: 'x' }).ok, '坏 JSON 拒绝')
ok(!formatEventPayload('{}', { typePath: 'a.__proto__' }).ok, '原型路径不能作为类型')

const n1 = normalizeEventFormatMapping({ typePath: ' event.type ', subjectPath: 'event.id' })
ok(n1.ok && n1.mapping.typePath === 'event.type' && n1.mapping.subjectPath === 'event.id', '映射校验并去掉首尾空白')
const n2 = normalizeEventFormatMapping({ typeLiteral: 'custom.event', idPath: 'event.event_id' })
ok(n2.ok && n2.mapping.idPath === 'event.event_id', '事件 id 路径进入映射')
ok(!normalizeEventFormatMapping({}).ok, '空映射拒绝')
ok(!normalizeEventFormatMapping({ typeLiteral: '' }).ok, '空固定类型拒绝')
ok(!normalizeEventFormatMapping({ typePath: 'a', extra: 1 }).ok, '未知字段拒绝')
ok(!normalizeEventFormatMapping({ typeLiteral: 'x\ny' }).ok, '多行固定类型拒绝')
ok(!normalizeEventFormatMapping({ typePath: '__proto__.type' }).ok, '原型路径映射拒绝')
ok(normalizeEventFormatMapping({ typeLiteral: 'custom.event' }).ok, '只有固定类型的映射可用')

if (failed) {
  console.error(`\n${failed} 项断言失败`)
  process.exitCode = 1
} else {
  console.log('\n✓ 通用事件格式化全部通过')
}
