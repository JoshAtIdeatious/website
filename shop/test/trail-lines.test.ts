import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trailDots, TRAIL_STYLE } from '../../trail-maps/js/trail-lines.js'

test('Dotted 4WD lines are single, evenly spaced dots, even round tight bends', () => {
  const zigzag = Array.from({ length: 60 }, (_, i) => [168.7 + (i % 2) * 0.0004, -45 + i * 0.0002])
  const track = (coordinates: number[][], more = {}) => ({ properties: { _id: 'w1', _4wd: 'yes', ...more }, geometry: { type: 'LineString', coordinates } })
  const deg = 27.16 / 111200, s = { ...TRAIL_STYLE, dotted: { deg, features: [track(zigzag.slice(0, 31)), track(zigzag.slice(30)), track([[168.8, -45], [168.8, -44.99]], { _4wd_public: true })] } }
  const dots = trailDots(null, s).features.map((f: { geometry: { coordinates: number[] } }) => f.geometry.coordinates)
  const apart = (a: number[], b: number[]) => Math.hypot((a[0] - b[0]) * Math.cos(45 * Math.PI / 180), a[1] - b[1]) / deg
  assert.ok(dots.length > 5 && dots.every(([x]: number[]) => x < 168.75), 'public tracks stay solid')
  for (const a of dots) {
    const gaps = dots.filter((b: number[]) => b !== a).map((b: number[]) => apart(a, b))
    assert.ok(Math.min(...gaps) > 4.7 && Math.min(...gaps) < 6)
  }
})
