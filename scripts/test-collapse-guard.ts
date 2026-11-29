// 误收起守卫（collapse-guard）回归：终端跑命令时「鼠标在岛上、未离开岛，岛偶发突然收回」。
// 触发链：终端输出洪泛重渲染卸载焦点元素 / 会话内 spawn 子进程链瞬间抢窗口激活，两者都产生
// focusout → 旧逻辑不看「指针是否还在岛内」「焦点是否真的离开窗口」直接收起。守卫规则：
//   · focusout + 焦点真的离开窗口（Alt-Tab/点其它应用）→ 收起（切走语义保留）
//   · focusout + 焦点还在 + 指针在面板保持区 → 绝不收起（用户没离开）
//   · move / leave 源语义不变（指针确实不在岛内）
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cursorInsideKeepZone, shouldAutoCollapse } from '../src/renderer/src/logic/collapse-guard.ts'

const rect = { left: 300, right: 900, bottom: 700 }
const inside = { x: 600, y: 500 }
const input = (over: Partial<Parameters<typeof shouldAutoCollapse>[0]>) => ({
  source: 'focusout' as const,
  focusGone: false,
  cursor: inside,
  panelRect: rect,
  innerWidth: 1600,
  ...over
})

// ① 用户没离开：focusout（程序性——焦点元素被卸载/激活被抢后已还回）+ 指针在岛内 → 不收起
assert.equal(shouldAutoCollapse(input({})), false, '焦点还在且指针在岛内时绝不自动收起')

// ② 用户真的切走（Alt-Tab / 点击其它应用 / 任务栏）→ 照常收起，指针位置不影响
assert.equal(shouldAutoCollapse(input({ focusGone: true })), true, '焦点真离开窗口时必须收起（切走语义）')
assert.equal(shouldAutoCollapse(input({ focusGone: true, cursor: null })), true, '无指针样本时焦点离开仍收起')

// ③ 焦点还在但指针已离开面板保持区（矩形外扩 48px 之外）→ 照旧收起（400ms 滞后语义）
assert.equal(shouldAutoCollapse(input({ cursor: { x: 600, y: rect.bottom + 49 } })), true, '指针在面板下方 48px 外应收起')
assert.equal(shouldAutoCollapse(input({ cursor: { x: 600, y: rect.bottom + 48 } })), false, '指针恰在面板下方 48px 边界算岛内')
assert.equal(shouldAutoCollapse(input({ cursor: { x: rect.left - 49, y: 500 } })), true, '指针在面板左 48px 外应收起')
assert.equal(shouldAutoCollapse(input({ cursor: { x: rect.left - 48, y: 500 } })), false, '指针恰在面板左 48px 边界算岛内')
assert.equal(shouldAutoCollapse(input({ cursor: { x: rect.right + 49, y: 500 } })), true, '指针在面板右侧之外应收起')

// ④ 面板矩形拿不到时退回旧版贴顶带判定（handleMove 的 260px 语义），两边一致
assert.equal(shouldAutoCollapse(input({ panelRect: null, cursor: { x: 800, y: 200 } })), false, '无矩形时指针在贴顶带内算岛内')
assert.equal(shouldAutoCollapse(input({ panelRect: null, cursor: { x: 800, y: 261 } })), true, '无矩形时指针低于贴顶带应收起')
assert.equal(cursorInsideKeepZone({ x: 5, y: 100 }, null, 1600), false, '贴顶带只认中央区（与 keepOpen 旧分支同款）')

// ⑤ 从未收到过 mousemove（热键唤出后焦点抖动）→ 无指针证据，维持旧收起行为
assert.equal(shouldAutoCollapse(input({ cursor: null })), true, '无指针样本时 focusout 仍收起')

// ⑥ move / leave 源语义完全不变：照旧收起
assert.equal(shouldAutoCollapse(input({ source: 'move' })), true, 'move 源语义不变')
assert.equal(shouldAutoCollapse(input({ source: 'leave' })), true, 'leave 源语义不变')
assert.equal(shouldAutoCollapse(input({ source: 'move', focusGone: true, cursor: null, panelRect: null })), true, 'move 源不受守卫影响')

// ⑦ 接线断言：App.tsx 的收起计时器必须走守卫，指针样本必须来自原生 mousemove
const appSource = readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')
assert.match(appSource, /scheduleHide = \(delay: number, source: HideSource\)/, '收起计时器必须携带触发源')
assert.match(appSource, /scheduleHide\(400, 'focusout'\)/, 'focusout 必须标记触发源（守卫只约束它）')
assert.match(appSource, /scheduleHide\(260, 'move'\)/, 'move 源保持原语义')
assert.match(appSource, /scheduleHide\(400, 'leave'\)/, 'leave 源保持原语义')
assert.match(appSource, /const collapse = shouldAutoCollapse\(\{ source, focusGone, cursor, panelRect, innerWidth: window\.innerWidth \}\)/, '收起计时器到期必须经 shouldAutoCollapse 裁决')
assert.match(appSource, /if \(!collapse\) return/, '守卫判定不收起时必须直接返回，不得把面板收回')
assert.match(appSource, /lastMouseRef\.current = \{ x: e\.clientX, y: e\.clientY \}/, '指针最后已知位置必须来自原生 mousemove（rAF 合并之前）')

console.log('collapse guard tests passed')
