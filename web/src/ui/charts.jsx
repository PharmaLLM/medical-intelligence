import { percent } from '../lib/format.js'

export const palette = { blue: '#2563EB', teal: '#0D9488', amber: '#F59E0B', violet: '#7C3AED', rose: '#E11D48', slate: '#94A3B8', sky: '#0EA5E9' }

export function StackedBar({ segments, unit = '', label, empty = '暂无数据。' }) {
  const shown = segments.filter(segment => segment.value > 0)
  const total = shown.reduce((sum, segment) => sum + segment.value, 0)
  if (!total) return <p className="muted">{empty}</p>
  let offset = 0
  return (
    <figure>
      <svg role="img" aria-label={label} className="block h-3.5 w-full overflow-hidden rounded-full bg-sunken" preserveAspectRatio="none" viewBox="0 0 100 10">
        {shown.map(segment => {
          const width = segment.value / total * 100
          const x = offset
          offset += width
          return <rect key={segment.label} x={x} width={width} height="10" fill={segment.color}><title>{`${segment.label} ${segment.value}${unit}`}</title></rect>
        })}
      </svg>
      <figcaption className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[12.5px]">
        {shown.map(segment => (
          <span key={segment.label} className="flex items-center gap-1.5 text-ink-2">
            <i className="size-2.5 rounded-sm" style={{ background: segment.color }} />
            {segment.label}<strong className="font-semibold text-ink">{Math.round(segment.value * 10) / 10}{unit}</strong>
            <span className="text-ink-3">{percent(segment.value / total)}</span>
          </span>
        ))}
      </figcaption>
    </figure>
  )
}

export function BarChart({ rows, color = palette.blue, empty = '暂无数据。' }) {
  if (!rows.length) return <p className="muted">{empty}</p>
  const max = Math.max(1, ...rows.map(row => row.value))
  return (
    <ul className="space-y-2.5">
      {rows.map(row => (
        <li key={row.label}>
          <div className="mb-1 flex justify-between gap-3 text-[12.5px]">
            <span className="text-ink-2">{row.label}</span><strong className="font-semibold">{row.value}</strong>
          </div>
          <svg aria-hidden="true" className="block h-2 w-full overflow-hidden rounded-full bg-sunken" preserveAspectRatio="none" viewBox="0 0 100 8">
            <rect width={row.value / max * 100} height="8" fill={row.color || color} />
          </svg>
        </li>
      ))}
    </ul>
  )
}

export function Gauge({ value, label, detail, color = palette.teal }) {
  const radius = 42
  const arc = Math.PI * radius
  const filled = value == null ? 0 : Math.max(0, Math.min(1, value)) * arc
  const d = `M 8 52 A ${radius} ${radius} 0 0 1 92 52`
  return (
    <figure className="flex flex-col items-center text-center">
      <svg viewBox="0 0 100 60" className="w-40" role="img" aria-label={`${label} ${percent(value)}`}>
        <path d={d} fill="none" stroke="#EFF4FA" strokeWidth="10" strokeLinecap="round" />
        {filled > 0 && <path d={d} fill="none" stroke={color} strokeWidth="10" strokeLinecap="round" strokeDasharray={`${filled} ${arc}`} />}
        <text x="50" y="52" textAnchor="middle" fontSize="18" fontWeight="700" fill={value < 0 ? '#BE123C' : '#0F172A'}>{percent(value)}</text>
      </svg>
      <figcaption className="mt-2">
        <div className="text-[13px] font-medium">{label}</div>
        {detail && <div className="muted">{detail}</div>}
      </figcaption>
    </figure>
  )
}

export function CompareBars({ rows, unit = '' }) {
  const max = Math.max(1, ...rows.map(row => row.value || 0))
  return (
    <ul className="space-y-3">
      {rows.map(row => (
        <li key={row.label} className="grid grid-cols-[64px_1fr_auto] items-center gap-3 text-[12.5px]">
          <span className="text-ink-2">{row.label}</span>
          <svg aria-hidden="true" className="block h-5 w-full overflow-hidden rounded bg-sunken" preserveAspectRatio="none" viewBox="0 0 100 10">
            <rect width={(row.value || 0) / max * 100} height="10" fill={row.color} />
          </svg>
          <strong className="min-w-16 text-right font-semibold">{row.text ?? `${row.value}${unit}`}</strong>
        </li>
      ))}
    </ul>
  )
}

export function StatusDots({ dots, label }) {
  return (
    <svg role="img" aria-label={label} width={dots.length * 13} height="12" className="block">
      {dots.map((dot, index) => <circle key={index} cx={6 + index * 13} cy="6" r="4.5" fill={dot.color}><title>{dot.title}</title></circle>)}
    </svg>
  )
}
