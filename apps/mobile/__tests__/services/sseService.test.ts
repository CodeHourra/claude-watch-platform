jest.mock('react-native-sse', () => {
  return jest.fn().mockImplementation(() => ({
    addEventListener: jest.fn(),
    removeAllEventListeners: jest.fn(),
    close: jest.fn(),
  }))
})

import { SseService } from '../../src/services/sseService'

describe('sseService', () => {
  let svc: SseService

  beforeEach(() => {
    svc = new SseService()
  })

  describe('getBackoffDelay', () => {
    test('returns exponential delays capped at 30000', () => {
      expect(svc.getBackoffDelay(0)).toBe(1000)
      expect(svc.getBackoffDelay(1)).toBe(2000)
      expect(svc.getBackoffDelay(2)).toBe(4000)
      expect(svc.getBackoffDelay(3)).toBe(8000)
      expect(svc.getBackoffDelay(4)).toBe(16000)
      expect(svc.getBackoffDelay(5)).toBe(30000)
      expect(svc.getBackoffDelay(10)).toBe(30000)
    })
  })

  describe('shouldFallbackToPolling', () => {
    test('returns false when failures are below 5', () => {
      for (let i = 0; i < 4; i++) {
        svc.recordFailure()
        expect(svc.shouldFallbackToPolling()).toBe(false)
      }
    })

    test('returns true when failures reach 5 or more', () => {
      for (let i = 0; i < 4; i++) svc.recordFailure()
      expect(svc.shouldFallbackToPolling()).toBe(false)
      svc.recordFailure()
      expect(svc.shouldFallbackToPolling()).toBe(true)
      svc.recordFailure()
      expect(svc.shouldFallbackToPolling()).toBe(true)
    })
  })

  describe('resetFailures', () => {
    test('clears failure count for polling fallback', () => {
      for (let i = 0; i < 5; i++) svc.recordFailure()
      expect(svc.shouldFallbackToPolling()).toBe(true)
      svc.resetFailures()
      expect(svc.shouldFallbackToPolling()).toBe(false)
    })
  })
})
