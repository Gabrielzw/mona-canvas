import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

interface Usage {
  date: string;
  projectId: string;
  project: string;
  site: string;
  model: string;
  currency: string;
  count: number;
  actual: number | null;
  estimate: number | null;
  unknown: number;
}
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 8 });

export function UsageCard() {
  const [rows, setRows] = useState<Usage[]>([]);
  const [error, setError] = useState("");
  const [project, setProject] = useState("");
  const [model, setModel] = useState("");
  const [date, setDate] = useState("");
  const refresh = () => {
    setError("");
    void invoke<Usage[]>("usage_report")
      .then(setRows)
      .catch((e) => setError(String(e)));
  };
  useEffect(refresh, []);
  const filtered = rows.filter(
    (r) =>
      (!date || r.date === date) && (!project || project === r.projectId) && (!model || r.model === model),
  );
  const totals = new Map<string, { actual: number | null; estimate: number | null }>();
  let unknown = 0,
    count = 0;
  for (const r of filtered) {
    count += r.count;
    unknown += r.unknown;
    if (r.actual === null && r.estimate === null) continue;
    const total = totals.get(r.currency) ?? { actual: null, estimate: null };
    for (const key of ["actual", "estimate"] as const)
      if (r[key] !== null) total[key] = (total[key] ?? 0) + r[key];
    totals.set(r.currency, total);
  }
  return (
    <Card className="rounded-2xl shadow-none">
      <CardHeader>
        <CardTitle className="flex items-center justify-between font-display text-base">
          生成与费用
          <button className="version-action text-xs" onClick={refresh}>
            刷新统计
          </button>
        </CardTitle>
        <CardDescription className="text-xs">
          按本地日期记录模型成功返回的结果，含提示词助手，不含本地处理。实际费用优先，未报价按提交时的单价估算。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-xs">
        <div className="flex items-center gap-2">
          <input
            type="date"
            aria-label="统计日期"
            className="node-field font-mono"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <select
            aria-label="统计项目"
            className="node-field min-w-0 flex-1 bg-card"
            value={project}
            onChange={(e) => setProject(e.target.value)}
          >
            <option value="">全部项目</option>
            {[...new Map(rows.map((r) => [r.projectId, r.project]))].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <select
            aria-label="统计模型"
            className="node-field min-w-0 flex-1 bg-card"
            value={model}
            onChange={(e) => setModel(e.target.value)}
          >
            <option value="">全部模型</option>
            {[...new Set(rows.map((r) => r.model))].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          <button
            className="version-action"
            onClick={() => {
              setProject("");
              setDate("");
              setModel("");
            }}
          >
            重置
          </button>
        </div>
        <div className="flex flex-wrap gap-3 rounded-lg bg-muted p-3 font-mono tabular-nums">
          生成 {count} 次 · 未知 {unknown} 次
          {[...totals].map(([unit, t]) => (
            <span key={unit}>
              {unit} {t.actual !== null && `实际 ${number.format(t.actual)} `}
              {t.estimate !== null && `估算 ${number.format(t.estimate)}`}
            </span>
          ))}
        </div>
        {error && <p className="text-destructive">{error}</p>}
        {filtered.length > 0 && (
          <div className="max-h-60 overflow-auto">
            <table className="w-full text-left tabular-nums">
              <thead className="sticky top-0 bg-card text-muted-foreground">
                <tr>
                  {["日期", "项目", "服务商 / 模型", "次数", "实际", "估算", "未知"].map((h) => (
                    <th className="p-2 font-medium" key={h}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((r, i) => (
                  <tr key={i} className="border-t">
                    <td className="p-2 font-mono whitespace-nowrap">{r.date}</td>
                    <td className="max-w-32 truncate" title={r.project}>
                      {r.project}
                    </td>
                    <td className="max-w-44 break-all">
                      {r.site} / {r.model}
                    </td>
                    <td>{r.count}</td>
                    {[r.actual, r.estimate].map((value, j) => (
                      <td key={j} className="px-2 font-mono">
                        {value === null ? "—" : `${number.format(value)} ${r.currency}`}
                      </td>
                    ))}
                    <td>{r.unknown}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
