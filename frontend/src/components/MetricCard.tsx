import { useEffect, useState } from 'react'
import type { LucideIcon } from 'lucide-react'

export default function MetricCard({ label, value, note, icon: Icon, tone = 'gold', trend, animate = false, suffix = '' }: {
  label: string
  value: string | number
  note: string
  icon: LucideIcon
  tone?: string
  trend?: 'up' | 'down'
  animate?: boolean
  suffix?: string
}) {
  const [displayValue, setDisplayValue] = useState(typeof value === 'number' ? 0 : value)
  useEffect(() => {
    if (typeof value !== 'number') {
      setDisplayValue(value)
      return
    }
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!animate || reducedMotion) {
      setDisplayValue(value)
      return
    }
    let frame = 0
    let startTime = 0
    const duration = 720
    const animateCount = (time: number) => {
      if (!startTime) startTime = time
      const progress = Math.min(1, (time - startTime) / duration)
      const eased = 1 - (1 - progress) ** 3
      setDisplayValue(Math.round(value * eased))
      if (progress < 1) frame = window.requestAnimationFrame(animateCount)
    }
    frame = window.requestAnimationFrame(animateCount)
    return () => window.cancelAnimationFrame(frame)
  }, [animate, value])
  const formattedValue = typeof displayValue === 'number' ? displayValue.toLocaleString('en-US') : displayValue
  return <div className={`metric-card metric-card-${tone}`}><div className="metric-top"><span>{label}</span><span className={`metric-icon ${tone}`}><Icon size={17} /></span></div>
    <div className="metric-value">{formattedValue}{typeof value === 'number' && suffix}</div><div className="metric-note">{trend && <span aria-label={trend === 'up' ? 'Increasing' : 'Decreasing'}>{trend === 'up' ? '↑' : '↓'}</span>}{note}</div>
  </div>
}
