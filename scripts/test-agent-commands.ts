// 本地 Agent 斜杠命令/技能发现与展开 + 权限档位映射（离线，不启动 Electron/CLI）。
// 覆盖：/命令解析、项目优先、命名空间、自定义命令展开、技能提示、权限 flag 映射。
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSlashInput, slashFilterQuery } from '../src/shared/agent-slash.ts'
import { listAgentSlash, expandAgentSlash } from '../src/main/agent-commands.ts'
import { agentCliCommandLine, usageOf } from '../src/main/agent-cli.ts'

const root = await mkdtemp(join(tmpdir(), 'aiisland-agent-commands-'))
const home = join(root, 'home')
const project = join(root, 'project')
const put = async (path: string, text: string): Promise<void> => {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, text, 'utf8')
}

try {
  // 用户级命令：普通 + 命名空间；用户级技能
  await put(join(home, '.claude', 'commands', 'refactor-clean.md'), [
    '---', 'description: 清理死代码', 'argument-hint: <路径>', '---',
    '请清理 $ARGUMENTS 里的死代码，路径 $1，第二参数 $2。'
  ].join('\n'))
  await put(join(home, '.claude', 'commands', 'team', 'deploy.md'), '部署到 $ARGUMENTS 环境。')
  await put(join(home, '.claude', 'skills', 'Review', 'SKILL.md'), [
    '---', 'name: Review', 'description: 代码审查技能', '---', '# Review', '按步骤检查。'
  ].join('\n'))
  // 项目级同名命令应覆盖用户级
  await put(join(project, '.claude', 'commands', 'refactor-clean.md'), '项目版：$ARGUMENTS')
  // Codex 技能目录
  await put(join(home, '.codex', 'skills', 'Docx', 'SKILL.md'), '---\ndescription: 文档技能\n---\n正文')

  // 1) 输入解析
  assert.deepEqual(parseSlashInput('/refactor-clean src/app.ts'), { name: 'refactor-clean', args: 'src/app.ts' })
  assert.deepEqual(parseSlashInput('  /team:deploy prod '), { name: 'team:deploy', args: 'prod' })
  assert.deepEqual(parseSlashInput('/refactor-clean'), { name: 'refactor-clean', args: '' })
  assert.equal(parseSlashInput('请用 /refactor-clean 清理'), null, '正文里的 / 不是命令')
  assert.equal(parseSlashInput('//双斜杠'), null)
  assert.equal(slashFilterQuery('/ref'), 'ref')
  assert.equal(slashFilterQuery('/周报'), '周报')
  assert.equal(slashFilterQuery('/refactor-clean src'), null, '带参数后不再弹候选')
  assert.equal(slashFilterQuery('hello'), null)

  // 2) 列表：项目优先、命名空间、技能说明
  const claude = await listAgentSlash('claude', project, { home })
  const byName = new Map(claude.map((i) => [`${i.kind}:${i.name}`, i]))
  assert.ok(byName.has('command:refactor-clean'))
  assert.equal(byName.get('command:refactor-clean')?.source, 'project', '项目命令优先于用户命令')
  assert.ok(byName.has('command:team:deploy'), '命名空间命令保留 :')
  assert.ok(byName.has('skill:Review'))
  assert.equal(byName.get('skill:Review')?.description, '代码审查技能')
  assert.ok(!claude.some((i) => i.kind === 'command' && i.name === 'Docx'), 'Codex 技能不进 Claude 列表')

  const codex = await listAgentSlash('codex', project, { home })
  assert.ok(codex.some((i) => i.kind === 'skill' && i.name === 'Docx'))
  assert.ok(codex.some((i) => i.kind === 'skill' && i.name === 'Review'), 'Codex 机器可回退读取 Claude 技能')

  // 3) 展开：自定义命令正文 + 参数替换（$ARGUMENTS / $1 / $2）
  const cmd = await expandAgentSlash('claude', 'refactor-clean', 'src/app.ts extra', project, { home })
  assert.equal(cmd.ok, true)
  assert.match(cmd.prompt || '', /^项目版：src\/app\.ts extra$/)
  const userCmd = await expandAgentSlash('claude', 'refactor-clean', 'a.ts b', join(root, 'empty'), { home })
  assert.match(userCmd.prompt || '', /请清理 a\.ts b 里的死代码，路径 a\.ts，第二参数 b。/)
  assert.doesNotMatch(userCmd.prompt || '', /description:|argument-hint:/, 'frontmatter 不应进入提示词')

  const namespaced = await expandAgentSlash('claude', 'team:deploy', 'prod', project, { home })
  assert.match(namespaced.prompt || '', /部署到 prod 环境。/)

  // 4) 展开：技能 → Skill 调用指令（带定义文件路径，便于回退读取）
  const skill = await expandAgentSlash('claude', 'Review', '检查这个 PR', project, { home })
  assert.equal(skill.ok, true)
  assert.match(skill.prompt || '', /请使用「Review」技能/)
  assert.match(skill.prompt || '', /检查这个 PR/)
  assert.match(skill.prompt || '', /SKILL\.md/)

  // 5) 未知/非法命令不抛错
  assert.equal((await expandAgentSlash('claude', 'nope', '', project, { home })).ok, false)
  assert.equal((await expandAgentSlash('claude', '../etc/passwd', '', project, { home })).ok, false)

  // 6) 权限档位 → CLI flag（默认不加任何权限 flag）
  assert.equal(agentCliCommandLine('claude', false, 'default'), 'claude -p --output-format stream-json --verbose --include-partial-messages')
  assert.match(agentCliCommandLine('claude', true, 'edits'), /-c --permission-mode acceptEdits$/)
  assert.match(agentCliCommandLine('claude', false, 'bypass'), /--permission-mode bypassPermissions$/)
  assert.equal(agentCliCommandLine('codex', false, 'default'), 'codex exec --json --skip-git-repo-check -')
  assert.match(agentCliCommandLine('codex', false, 'edits'), /--approve-for-me -$/)
  assert.match(agentCliCommandLine('codex', false, 'bypass'), /--dangerously-bypass-approvals-and-sandbox -$/)
  assert.match(agentCliCommandLine('claude', false, 'default', 'opus'), /--model opus$/)
  assert.match(agentCliCommandLine('codex', false, 'default', 'gpt-5.6'), /-m gpt-5\.6 -$/)
  // 7) CLI 用量解析：Claude（tokens+cost）与 Codex（只有 tokens）/ 畸形输入不抛错
  const claudeUsage = usageOf({ usage: { input_tokens: 1200, output_tokens: 340 }, total_cost_usd: 0.0123 })
  assert.deepEqual(claudeUsage, { inputTokens: 1200, outputTokens: 340, costUsd: 0.0123 })
  const codexUsage = usageOf({ usage: { input_tokens: 88, output_tokens: 12 } })
  assert.deepEqual(codexUsage, { inputTokens: 88, outputTokens: 12 })
  assert.equal(usageOf({ usage: { input_tokens: 'bad' } }), undefined, '畸形用量不显示')
  assert.equal(usageOf({}), undefined)

  console.log('agent commands: slash list/expand + permission flags OK')
} finally {
  await rm(root, { recursive: true, force: true }).catch(() => {})
}
