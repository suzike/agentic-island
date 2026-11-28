// WP-5 裁决日志：JSONL 追加 + 分页读。明文但写死**不进任何导出 bundle**
//（Profile 导出白名单只有 verifyConfigs/budget/trust/ruleSettings；记忆文件不在导出面里）。
// 全程本地；LLM 提炼失败时原始裁决列表直接作为草稿——不依赖模型也能用。
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SuperDecisionRecord } from '../../shared/protocol'

export type DecisionAppend = Omit<SuperDecisionRecord, 'at'> & { at?: number }

export class DecisionLog {
  private queue: Promise<void> = Promise.resolve()
  private file: string
  private now: () => number
  constructor(file: string, now: () => number = Date.now) {
    this.file = file
    this.now = now
  }

  /** 追加一行；串行化写（快速连拍/答不交错字节）。 */
  append(rec: DecisionAppend): Promise<void> {
    const job = this.queue.then(async () => {
      const line = JSON.stringify({ ...rec, at: rec.at ?? this.now() })
      try { await appendFile(this.file, line + '\n', 'utf8') }
      catch {
        await mkdir(dirname(this.file), { recursive: true })
        await appendFile(this.file, line + '\n', 'utf8')
      }
    })
    this.queue = job.catch(() => {})
    return job
  }

  /** 倒序分页（最新在前）。rule 缺省=全部规则。 */
  async page(rule?: string, limit = 50): Promise<SuperDecisionRecord[]> {
    const hits = (await this.all()).filter((r) => !rule || r.rule === rule)
    return hits.slice(-limit).reverse()
  }

  /** 提炼输入：该规则近 N 条裁决（最早在前，给 LLM 看时间顺序）。 */
  async recent(rule: string, limit = 30): Promise<SuperDecisionRecord[]> {
    return (await this.all()).filter((r) => r.rule === rule).slice(-limit)
  }

  private async all(): Promise<SuperDecisionRecord[]> {
    try {
      const text = await readFile(this.file, 'utf8')
      return text.split('\n').filter((line) => line.trim()).flatMap((line) => {
        try { return [JSON.parse(line) as SuperDecisionRecord] } catch { return [] }
      }).filter((r) => r.action === 'answer' || r.action === 'resolve')
    } catch { return [] }
  }
}
