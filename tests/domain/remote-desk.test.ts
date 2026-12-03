import { describe, expect, it } from 'vitest';
import {
  builtInRelayUrl,
  formatRemoteId,
  isMixedContent,
  normalizeRemoteId,
  relayWsUrl,
  remoteFailMessage,
  toNormalized,
} from '@/domain/remote-desk';

describe('remote desk helpers', () => {
  it('accepts 9-digit IDs with spaces or dashes', () => {
    expect(normalizeRemoteId('123 456 789')).toBe('123456789');
    expect(normalizeRemoteId('123-456-789')).toBe('123456789');
    expect(normalizeRemoteId('12345678')).toBeNull();
    expect(normalizeRemoteId('1234567890')).toBeNull();
    expect(formatRemoteId('123456789')).toBe('123 456 789');
  });

  it('turns what people type into the relay websocket URL', () => {
    expect(relayWsUrl('192.168.1.10:8765')).toBe('ws://192.168.1.10:8765/ws');
    expect(relayWsUrl('https://relay.example.com/')).toBe('wss://relay.example.com/ws');
    expect(relayWsUrl('wss://relay.example.com/ws')).toBe('wss://relay.example.com/ws');
    expect(relayWsUrl('http://localhost:8765')).toBe('ws://localhost:8765/ws');
    expect(relayWsUrl('  ')).toBeNull();
  });

  it('uses the relay built into this site', () => {
    expect(builtInRelayUrl('https:', 'ktech-erp.onrender.com')).toBe('wss://ktech-erp.onrender.com/kdesk/ws');
    expect(builtInRelayUrl('http:', 'localhost:3000')).toBe('ws://localhost:3000/kdesk/ws');
  });

  it('flags ws:// from an https page except loopback', () => {
    expect(isMixedContent('https:', 'ws://192.168.1.10:8765/ws')).toBe(true);
    expect(isMixedContent('https:', 'wss://relay.example.com/ws')).toBe(false);
    expect(isMixedContent('https:', 'ws://localhost:8765/ws')).toBe(false);
    expect(isMixedContent('http:', 'ws://192.168.1.10:8765/ws')).toBe(false);
  });

  it('normalises and clamps pointer positions', () => {
    const rect = { left: 10, top: 20, width: 200, height: 100 };
    expect(toNormalized(110, 70, rect)).toEqual({ x: 0.5, y: 0.5 });
    expect(toNormalized(0, 500, rect)).toEqual({ x: 0, y: 1 });
    expect(toNormalized(5, 5, { left: 0, top: 0, width: 0, height: 0 })).toEqual({ x: 0, y: 0 });
  });

  it('explains relay failures in Thai', () => {
    expect(remoteFailMessage('bad_password')).toBe('รหัสผ่านไม่ถูกต้อง');
    expect(remoteFailMessage('weird')).toContain('weird');
  });
});
