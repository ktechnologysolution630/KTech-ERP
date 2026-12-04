import { describe, expect, it } from 'vitest';
import {
  builtInRelayUrl,
  formatRemoteId,
  isMixedContent,
  normalizeRemoteId,
  parseRemoteFrame,
  relayWsUrl,
  remoteFailMessage,
  toNormalized,
  wheelPixels,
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

  it('reads whole frames and changed-part patches from the host', () => {
    const full = new Uint8Array([0x46, 0xff, 0xd8, 0xff]);
    const f = parseRemoteFrame(full.buffer);
    expect(f?.kind).toBe('full');
    expect(f?.kind === 'full' && Array.from(f.jpeg)).toEqual([0xff, 0xd8, 0xff]);

    // "P", 2 patches: (16, 32) 2 bytes, (1000, 900) 1 byte
    const buf = new ArrayBuffer(3 + 8 + 2 + 8 + 1);
    const v = new DataView(buf);
    v.setUint8(0, 0x50);
    v.setUint16(1, 2, true);
    v.setUint16(3, 16, true);
    v.setUint16(5, 32, true);
    v.setUint32(7, 2, true);
    v.setUint8(11, 0xaa);
    v.setUint8(12, 0xbb);
    v.setUint16(13, 1000, true);
    v.setUint16(15, 900, true);
    v.setUint32(17, 1, true);
    v.setUint8(21, 0xcc);
    const p = parseRemoteFrame(buf);
    expect(p?.kind).toBe('patch');
    if (p?.kind !== 'patch') return;
    expect(p.patches.map((x) => [x.x, x.y, Array.from(x.jpeg)])).toEqual([
      [16, 32, [0xaa, 0xbb]],
      [1000, 900, [0xcc]],
    ]);
    expect(parseRemoteFrame(buf.slice(0, 15))).toBeNull(); // cut off
    expect(parseRemoteFrame(new Uint8Array([0x58]).buffer)).toBeNull();
  });

  it('turns wheel lines and pages into pixels', () => {
    expect(wheelPixels(100, 0)).toBe(100);
    expect(wheelPixels(3, 1)).toBe(120);
    expect(wheelPixels(1, 2)).toBe(800);
  });
});
