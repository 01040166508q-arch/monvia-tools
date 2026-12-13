// 실시간 네트워크 모듈 — WebSocket으로 골목(방) 접속, 위치/행동/채팅/메모 동기화
// 자동 재연결(지수 백오프) 포함. 서버 프로토콜은 server/src/index.js 참고.

const API_BASE = import.meta.env.VITE_API_BASE || '';
const WS_BASE = import.meta.env.VITE_WS_BASE || '';

export function apiUrl(path) {
  return `${API_BASE}${path}`;
}

export class VillageNetwork extends EventTarget {
  constructor() {
    super();
    this.ws = null;
    this.room = 1;
    this.name = '느린 퇴근길';
    this.color = '#7fb069';
    this.you = null;
    this.count = 0;
    this.peers = new Map();
    this.memos = [];
    this.guestbook = [];
    this.connected = false;
    this._retry = 0;
    this._closedByUser = false;
    this._pingTimer = null;
  }

  connect(room = 1, name = this.name, color = this.color) {
    this.room = room;
    this.name = name;
    this.color = color;
    this._closedByUser = false;
    this._open();
  }

  switchRoom(room) {
    this.disconnect();
    this.connect(room, this.name, this.color);
  }

  disconnect() {
    this._closedByUser = true;
    clearInterval(this._pingTimer);
    try { this.ws?.close(); } catch { /* noop */ }
    this.ws = null;
    this.connected = false;
  }

  _open() {
    const base = WS_BASE || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
    const qs = new URLSearchParams({ room: String(this.room), name: this.name, color: this.color });
    const ws = new WebSocket(`${base}/ws?${qs}`);
    this.ws = ws;

    ws.onopen = () => {
      this.connected = true;
      this._retry = 0;
      this.emit('status', { connected: true, room: this.room });
      clearInterval(this._pingTimer);
      this._pingTimer = setInterval(() => this.send({ type: 'ping' }), 25000);
    };

    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      this._handle(msg);
    };

    ws.onclose = () => {
      this.connected = false;
      clearInterval(this._pingTimer);
      this.emit('status', { connected: false, room: this.room });
      if (!this._closedByUser) {
        const delay = Math.min(10000, 500 * 2 ** this._retry++);
        setTimeout(() => { if (!this._closedByUser) this._open(); }, delay);
      }
    };

    ws.onerror = () => { try { ws.close(); } catch { /* noop */ } };
  }

  _handle(msg) {
    switch (msg.type) {
      case 'welcome':
        this.you = msg.you;
        this.count = msg.count;
        this.peers = new Map(msg.peers.map((p) => [p.id, p]));
        this.memos = msg.memos || [];
        this.guestbook = msg.guestbook || [];
        break;
      case 'join':
        this.peers.set(msg.peer.id, msg.peer);
        this.count = msg.count;
        break;
      case 'leave':
        this.peers.delete(msg.id);
        this.count = msg.count;
        break;
      case 'move': {
        const p = this.peers.get(msg.id);
        if (p) Object.assign(p, { x: msg.x, z: msg.z, ry: msg.ry, action: msg.action });
        break;
      }
      case 'action': {
        const p = this.peers.get(msg.id);
        if (p) p.action = msg.action;
        break;
      }
      case 'memo':
        this.memos.push(msg.memo);
        break;
      case 'guestbook':
        this.guestbook.push(msg.entry);
        break;
      case 'pong':
        this.count = msg.count;
        break;
      default:
        break;
    }
    this.emit(msg.type, msg);
    this.emit('change', msg);
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  send(payload) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  sendMove(x, z, ry, action) { return this.send({ type: 'move', x, z, ry, action }); }
  sendAction(action, emoji = '') { return this.send({ type: 'action', action, emoji }); }
  sendChat(text) { return this.send({ type: 'chat', text }); }
  sendMemo(text) { return this.send({ type: 'memo', text }); }
  sendGuestbook(text) { return this.send({ type: 'guestbook', text }); }
}
