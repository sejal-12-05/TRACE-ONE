import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Activity } from 'lucide-react'
import MetricCard from './MetricCard'

describe('MetricCard', () => {
  it('renders the backend metric label, value, and context', () => {
    const markup = renderToStaticMarkup(createElement(MetricCard, {
      label: 'Open investigations', value: 12, note: 'Requires human review', icon: Activity,
    }))
    expect(markup).toContain('Open investigations')
    expect(markup).toContain('12')
    expect(markup).toContain('Requires human review')
  })
})
