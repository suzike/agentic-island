// 岛面板自动收起裁决（纯逻辑，无运行时 import——scripts/test-collapse-guard.ts 直接 raw-node 加载）。
//
// 背景（2026-11 用户实测）：鼠标明明还在岛上操作、未离开岛，岛偶发突然收回，终端分区跑命令
// （真实 claude 轮次）时高发。取证（scripts/probe-collapse.mjs）确认了两条误收起链，都汇聚在
// scheduleHide 的 focusout 源：
//   ① 终端输出洪泛重渲染会卸载正在持有焦点的元素（按钮/输入框被替换）→ 真实 focusout → 计时收起；
//   ② 会话内 spawn（ConPTY 派生 node/git 等子进程链、控制台窗口闪现）瞬间抢走窗口激活 →
//      焦点元素 blur → focusout → 计时收起；抢夺结束窗口往往随即回到前台（hasFocus 恢复 true）。
// 两条链里「用户」都没离开——指针还在岛内。focusout ≠ 用户离开，不能作为收起依据。
//
// 裁决规则（shouldAutoCollapse）：
//   · move 源：本来就只在指针移出面板保持区后排定，照旧收起（真正的「鼠标移出岛」语义）；
//   · leave 源：document mouseleave 是 OS 报告指针已出窗口边界，照旧收起；
//   · focusout 源：
//       - document.hasFocus() === false → 用户真的切走了（Alt-Tab / 点击其它应用 / 任务栏），收起；
//       - 焦点还在 + 指针最后已知位置仍在面板保持区 → 用户没离开，绝不收起；
//       - 焦点还在 + 指针不在保持区 → 旧的 400ms 滞后语义（指针已离开面板区域）。

export type HideSource = 'move' | 'leave' | 'focusout'

export interface AutoCollapseInput {
  source: HideSource
  /** document.hasFocus() 的反义：窗口真的失去了前台焦点（用户切换到别的应用） */
  focusGone: boolean
  /** 指针最后已知位置（渲染层 client 坐标）；null = 本次会话尚未收到过任何 mousemove */
  cursor: { x: number; y: number } | null
  /** 展开面板的矩形（getBoundingClientRect 的必要字段）；null = 面板未展开，退回旧版贴顶带判定 */
  panelRect: { left: number; right: number; bottom: number } | null
  innerWidth: number
}

/** 指针是否在「面板保持区」内：面板矩形外扩 48px（与 handleMove 的 keepOpen 完全同款），面板未展开时退回旧版 260px 贴顶带 */
export function cursorInsideKeepZone(cursor: AutoCollapseInput['cursor'], panelRect: AutoCollapseInput['panelRect'], innerWidth: number): boolean {
  if (!cursor) return false
  if (panelRect) {
    return cursor.y <= panelRect.bottom + 48 && cursor.x >= panelRect.left - 48 && cursor.x <= panelRect.right + 48
  }
  return cursor.y <= 260 && Math.abs(cursor.x - innerWidth / 2) <= innerWidth / 2 - 10
}

/**
 * 自动收起最终裁决：返回 true = 允许 setRevealed(false)。
 * 只有 focusout 源受新规则约束；move/leave 保持既有语义（指针确实不在岛内）。
 */
export function shouldAutoCollapse(input: AutoCollapseInput): boolean {
  if (input.source !== 'focusout') return true
  if (input.focusGone) return true
  return !cursorInsideKeepZone(input.cursor, input.panelRect, input.innerWidth)
}
