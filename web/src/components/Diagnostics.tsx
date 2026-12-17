import { useState } from 'react'

export function Diagnostics() {
  const [report, setReport] = useState('')

  const loadReport = async () => {
    setReport('正在读取诊断信息…')
    try {
      const res = await fetch('/api/debug')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setReport(JSON.stringify(await res.json(), null, 2))
    } catch (error) {
      setReport(`无法读取本地服务状态（${error instanceof Error ? error.message : '请求失败'}）`)
    }
  }

  return (
    <details
      className="mt-3 text-left text-xs text-slate-300"
      onToggle={(event) => {
        if (event.currentTarget.open) void loadReport()
      }}
    >
      <summary className="cursor-pointer text-indigo-400">查看诊断信息</summary>
      <pre className="mt-2 max-h-60 overflow-auto rounded-lg bg-slate-950 p-3">{report}</pre>
    </details>
  )
}
