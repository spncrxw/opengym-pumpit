// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { webauthnOK } from './api.js'

const originalPublicKeyCredential = window.PublicKeyCredential
const originalCredentials = navigator.credentials

function setCapability(target, property, value) {
  Object.defineProperty(target, property, { configurable: true, value })
}

afterEach(() => {
  setCapability(window, 'PublicKeyCredential', originalPublicKeyCredential)
  setCapability(navigator, 'credentials', originalCredentials)
})

describe('webauthnOK', () => {
  it('accepts WebAuthn when PublicKeyCredential is exposed', () => {
    setCapability(window, 'PublicKeyCredential', class PublicKeyCredential {})
    setCapability(navigator, 'credentials', {})
    expect(webauthnOK()).toBe(true)
  })

  it('does not reject WebAuthn when the generic credentials check is unavailable', () => {
    setCapability(window, 'PublicKeyCredential', class PublicKeyCredential {})
    setCapability(navigator, 'credentials', undefined)
    expect(webauthnOK()).toBe(true)
  })

  it('rejects browsers without the WebAuthn credential type', () => {
    setCapability(window, 'PublicKeyCredential', undefined)
    setCapability(navigator, 'credentials', {})
    expect(webauthnOK()).toBe(false)
  })
})

describe('apiUrl', () => {
  it('never produces an absolute /api path (the portal hosts serve another backend there)', async () => {
    const { apiUrl } = await import('./api.js')
    expect(apiUrl('/api/me')).toBe('api/me')
    expect(apiUrl('/api/data?x=1')).toBe('api/data?x=1')
    expect(apiUrl('/api/me')).not.toMatch(/^\//)
  })
  it('still honours a paired remote base (mobile build only)', async () => {
    const { apiUrl } = await import('./api.js')
    expect(apiUrl('/api/me', 'https://gym.example.com')).toBe('https://gym.example.com/api/me')
  })
})
