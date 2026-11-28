// WP-18 循环拉起会话的审批静默档：loopRun × 档位 × 卡片类型 → 是否静默（纯函数，零网络零 electron）。
// 安全红线：只做静默，不做自动放行——任何疑虑一律不静默（宁可多打扰，不可漏提醒）。
import assert from 'node:assert/strict'
import { loopApprovalSilent } from '../src/shared/super-loop-approval.ts'

// ===== 默认/常规档：全部照常提醒（保守默认） =====
assert.equal(loopApprovalSilent('run-42', 'normal', 'approval'), false, 'normal 档审批不静默')
assert.equal(loopApprovalSilent('run-42', 'normal', 'plan'), false, 'normal 档计划不静默')
assert.equal(loopApprovalSilent('run-42', undefined, 'approval'), false, '未配置 = normal = 不静默')
assert.equal(loopApprovalSilent('run-42', null, 'plan'), false, 'null = 不静默')
assert.equal(loopApprovalSilent('run-42', 'loud' as never, 'approval'), false, '非法档位按 normal = 不静默')

// ===== quiet + loopRun：审批/计划卡静默（不响铃不弹岛不 urgent，但照常进队列） =====
assert.equal(loopApprovalSilent('run-42', 'quiet', 'approval'), true, 'quiet+循环会话审批静默')
assert.equal(loopApprovalSilent('run-7', 'quiet', 'plan'), true, 'quiet+循环会话计划审阅静默')
assert.equal(loopApprovalSilent('run-1', 'quiet', 'waiting'), false, '等待回复不在静默范围（照常提醒）')

// ===== quiet + 前台会话（无 loopRun）：如实不静默 =====
assert.equal(loopApprovalSilent(undefined, 'quiet', 'approval'), false, '前台会话（无标记）不静默')
assert.equal(loopApprovalSilent(null, 'quiet', 'plan'), false, 'null 标记不静默')
assert.equal(loopApprovalSilent('', 'quiet', 'approval'), false, '空串标记（旧版 hook 未透传）不静默')
assert.equal(loopApprovalSilent('   ', 'quiet', 'approval'), false, '纯空白标记视为无标记，不静默')
assert.equal(loopApprovalSilent(42 as never, 'quiet', 'approval'), false, '非字符串标记 = 关联键缺失，不静默')

process.stdout.write('loopApprovalSilent：默认不打扰、quiet 只静默带 loopRun 的审批/计划卡、关联键缺失一律不静默 —— 全部通过\n')
