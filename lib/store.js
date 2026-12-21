/**
 * 持久化与实时订阅仓库：以 Match + Seat + SessionBinding 为核心。
 *
 * 落盘到 $DSH_HOME/dsh-xiangqi/matches.json（UTF-8 无 BOM 原子写入），
 * 严禁新增 DSH session 事件类型。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { restoreGameBoard } from './rules.js';

const MAX_HISTORY = 400;
const MAX_CHATTER = 120;
const MAX_MATCHES = 80;

export function resolveDataDir() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(home, 'dsh-xiangqi');
}

let tmpSeq = 0;

function writeUtf8NoBomAtomic(file, content) {
  tmpSeq = (tmpSeq + 1) % 1000000;
  const tmp = `${file}.${process.pid}.${Date.now()}.${tmpSeq}.tmp`;
  fs.writeFileSync(tmp, content, { encoding: 'utf8' });
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
      fs.writeFileSync(file, content, { encoding: 'utf8' });
      return;
    }
    throw err;
  }
}

export class MatchStore {
  constructor(dir = resolveDataDir()) {
    this.dir = dir;
    this.file = path.join(dir, 'matches.json');
    /** @type {Map<string, object>} */
    this.matches = new Map();
    /** @type {Map<string, { matchId: string, seat: 'red'|'black', agentSeat?: 'red'|'black' }>} */
    this.bindings = new Map();
    /** @type {Map<string, string>} sessionId -> personaId */
    this.sessionPersonas = new Map();
    /** @type {{ defaultWorkspaceId: string }} */
    this.preferences = { defaultWorkspaceId: '' };
    /** @type {Set<Function>} */
    this.listeners = new Set();
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '');
      const data = JSON.parse(raw);
      for (const m of data.matches || []) {
        if (m && m.id && m.game) {
          restoreGameBoard(m.game);
          this.matches.set(m.id, m);
        }
      }
      for (const [sid, b] of Object.entries(data.bindings || {})) {
        if (b && b.matchId && this.matches.has(b.matchId)) {
          this.bindings.set(sid, b);
        }
      }
      for (const [sid, pid] of Object.entries(data.sessionPersonas || {})) {
        if (typeof pid === 'string' && pid) {
          this.sessionPersonas.set(sid, pid);
        }
      }
      if (data.preferences && typeof data.preferences === 'object') {
        this.preferences = {
          defaultWorkspaceId: typeof data.preferences.defaultWorkspaceId === 'string' ? data.preferences.defaultWorkspaceId : '',
        };
      }
    } catch {
      /* 首次运行或文件缺失时从空状态初始化 */
    }
  }

  save() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const list = [...this.matches.values()].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
      if (list.length > MAX_MATCHES) {
        const keep = new Set(list.slice(0, MAX_MATCHES).map((m) => m.id));
        for (const id of [...this.matches.keys()]) {
          if (!keep.has(id)) this.matches.delete(id);
        }
        for (const [sid, b] of [...this.bindings.entries()]) {
          if (!keep.has(b.matchId)) this.bindings.delete(sid);
        }
      }
      const payload = {
        version: 1,
        matches: [...this.matches.values()],
        bindings: Object.fromEntries(this.bindings),
        sessionPersonas: Object.fromEntries(this.sessionPersonas),
        preferences: this.preferences,
      };
      writeUtf8NoBomAtomic(this.file, JSON.stringify(payload, null, 2));
    } catch {
      /* 磁盘异常不中断内存状态 */
    }
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event, payload) {
    for (const fn of this.listeners) {
      try {
        fn(event, payload);
      } catch {
        /* 单个监听异常不影响其他监听 */
      }
    }
  }

  nextId(prefix = 'xq') {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  }

  getMatch(matchId) {
    return this.matches.get(matchId) || null;
  }

  listMatches() {
    return [...this.matches.values()].sort((a, b) =>
      String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')),
    );
  }

  getBinding(sessionId) {
    if (!sessionId) return null;
    const b = this.bindings.get(sessionId);
    if (!b) return null;
    const match = this.matches.get(b.matchId);
    if (!match) return null;
    return { ...b, match };
  }

  isSessionBound(sessionId) {
    return !!this.getBinding(sessionId);
  }

  bindSession(sessionId, binding) {
    if (!sessionId || !binding?.matchId) return;
    this.bindings.set(sessionId, {
      matchId: binding.matchId,
      seat: binding.seat,
      ...(binding.agentSeat ? { agentSeat: binding.agentSeat } : {}),
    });
    this.save();
  }

  unbindSession(sessionId) {
    if (this.bindings.delete(sessionId)) {
      this.save();
    }
  }

  setSessionPersona(sessionId, personaId) {
    if (!sessionId) return;
    if (!personaId) this.sessionPersonas.delete(sessionId);
    else this.sessionPersonas.set(sessionId, personaId);
    this.save();
  }

  getSessionPersona(sessionId) {
    return sessionId ? this.sessionPersonas.get(sessionId) || null : null;
  }

  saveMatch(match, reason = 'updated') {
    if (!match || !match.id) return null;
    if (match.game?.history?.length > MAX_HISTORY) {
      match.game.history = match.game.history.slice(-MAX_HISTORY);
    }
    if (match.chatter?.length > MAX_CHATTER) {
      match.chatter = match.chatter.slice(-MAX_CHATTER);
    }
    match.updatedAt = new Date().toISOString();
    this.matches.set(match.id, match);
    this.save();
    this.emit('match-updated', { matchId: match.id, reason });
    return match;
  }

  getPreferences() {
    return { ...this.preferences };
  }

  setPreferences(patch = {}) {
    this.preferences = { ...this.preferences, ...patch };
    this.save();
    return this.getPreferences();
  }

  deleteMatch(matchId) {
    if (!matchId || !this.matches.has(matchId)) return false;
    this.matches.delete(matchId);
    for (const [sid, b] of [...this.bindings.entries()]) {
      if (b?.matchId === matchId) this.bindings.delete(sid);
    }
    this.save();
    this.emit('match-updated', { matchId, reason: 'deleted' });
    return true;
  }

  appendChatter(match, entry) {
    if (!match) return;
    if (!Array.isArray(match.chatter)) match.chatter = [];
    match.chatter.push({
      id: this.nextId('chat'),
      at: new Date().toISOString(),
      ...entry,
    });
    this.saveMatch(match, 'chatter');
  }
}
