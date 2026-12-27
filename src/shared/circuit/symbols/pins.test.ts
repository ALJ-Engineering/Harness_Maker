import { describe, it, expect } from 'vitest'
import { CONTACT_SYMBOLS, OPERATED_SYMBOLS, SYMBOL_PINS } from './pins'

describe('SYMBOL_PINS', () => {
  const all = Object.entries(SYMBOL_PINS).flatMap(([symbol, pins]) =>
    Object.entries(pins).map(([name, p]) => ({ at: `${symbol}.${name}`, ...p }))
  )

  it('puts every pin on the 2.5 mm grid', () => {
    expect(all.filter((p) => p.x % 2.5 !== 0 || p.y % 2.5 !== 0)).toEqual([])
  })

  it('puts every pin on the rectangle x 5–35, y 7.5–30', () => {
    const onEdge = (p: { x: number; y: number }): boolean =>
      p.x >= 5 && p.x <= 35 && p.y >= 7.5 && p.y <= 30 && (p.x === 5 || p.x === 35 || p.y === 7.5 || p.y === 30)
    expect(all.filter((p) => !onEdge(p))).toEqual([])
  })

  it('has the pins of each symbol', () => {
    const names = Object.fromEntries(Object.entries(SYMBOL_PINS).map(([s, pins]) => [s, Object.keys(pins).join(' ')]))
    const two = '1 2'
    expect(names).toEqual({
      coil: two, no: two, nc: two, pushbutton: two, 'pushbutton-nc': two, estop: two, lamp: two, fuse: two, resistor: two,
      breaker1: two,
      diode: 'a k',
      battery: 'plus minus',
      'plc-input': 'in',
      pe: '1',
      sensor3: 'plus out minus',
      changeover: 'com no nc',
      contact3: 'in1 in2 in3 out1 out2 out3',
      breaker3: 'in1 in2 in3 out1 out2 out3',
      motor1: 'l n pe',
      motor3: 'u v w pe'
    })
  })

  it('places the pins', () => {
    expect(SYMBOL_PINS.changeover).toEqual({
      com: { x: 20, y: 7.5, dir: 'up' },
      no: { x: 20, y: 30, dir: 'down' },
      nc: { x: 32.5, y: 30, dir: 'down' }
    })
    expect(SYMBOL_PINS.sensor3.minus).toEqual({ x: 32.5, y: 30, dir: 'down' })
    expect(SYMBOL_PINS.contact3.in1).toEqual({ x: 7.5, y: 7.5, dir: 'up' })
    expect(SYMBOL_PINS.breaker3.out3).toEqual({ x: 32.5, y: 30, dir: 'down' })
    expect(SYMBOL_PINS.motor1.n).toEqual({ x: 32.5, y: 7.5, dir: 'up' })
    expect(SYMBOL_PINS.motor3.pe).toEqual({ x: 35, y: 20, dir: 'right' })
  })

  it('names the contact symbols, and those that a hand or a fault operates', () => {
    expect(CONTACT_SYMBOLS).toEqual(['no', 'nc', 'changeover', 'contact3'])
    expect(OPERATED_SYMBOLS).toEqual(['breaker1', 'breaker3', 'estop', 'pushbutton', 'pushbutton-nc'])
  })
})
