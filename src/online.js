/**
 * Ultimatch Online Multiplayer — Zero-Backend WebRTC Room Controller (Trystero 0.27)
 *
 * Host-authoritative peer-to-peer architecture tailored for static GitHub Pages:
 * - No backend servers, accounts, or API keys required.
 * - Uses Trystero 0.27 (encrypted multi-relay WebRTC signaling) loaded lazily on demand,
 *   with multi-CDN + Nostr/MQTT fallback and a same-browser BroadcastChannel bridge so
 *   both cross-device internet play and same-browser multi-tab testing connect reliably.
 * - Host runs the pure rules engine (`src/engine.js`) and sends each player a sanitized state
 *   containing only the public board + that player's private hand.
 * - Supports browser refresh recovery for BOTH guests and the host.
 */
import {
  DEFAULT_MULTIPLAYER_RULES,
  createMultiplayerGame,
  donateToAltaHandForPlayer,
  setTradeOffer,
  executeTrade,
  playMove,
  passTurn,
  resolveUltimatchReward,
  sanitizeStateForPlayer,
} from './engine.js';

export const TRYSTERO_CANDIDATE_URLS = Object.freeze([
  { label: 'Nostr (esm.run)', url: 'https://esm.run/trystero@0.27.0' },
  { label: 'Nostr (jsDelivr)', url: 'https://cdn.jsdelivr.net/npm/trystero@0.27.0/+esm' },
  { label: 'Nostr (esm.sh)', url: 'https://esm.sh/trystero@0.27.0' },
  { label: 'MQTT (esm.run)', url: 'https://esm.run/@trystero-p2p/mqtt@0.27.0' },
  { label: 'MQTT (jsDelivr)', url: 'https://cdn.jsdelivr.net/npm/@trystero-p2p/mqtt@0.27.0/+esm' },
]);

const APP_ID = 'jasonrussell004.github.io/ultimatch';
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TAB_SESSION_KEY = 'ultimatch_online_tab_session_v1';
const HOST_BACKUP_PREFIX = 'ultimatch_host_backup_v1_';
const GUEST_SEAT_PREFIX = 'ultimatch_guest_seat_v1_';
const MAX_PLAYERS = 5;
const BACKUP_TTL_MS = 12 * 60 * 60 * 1000;

export function generateRoomCode(length = 4) {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return out;
}

export function normalizeRoomCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

export function generateClientId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `u_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
  }
  return `u_${Math.random().toString(36).slice(2, 14)}`;
}

async function loadTrysteroModule() {
  let lastErr = null;
  for (const candidate of TRYSTERO_CANDIDATE_URLS) {
    try {
      const mod = await import(candidate.url);
      if (typeof mod?.joinRoom === 'function') {
        return { joinRoom: mod.joinRoom, getRelaySockets: mod.getRelaySockets, label: candidate.label };
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `Could not load WebRTC networking module from CDN (${lastErr?.message || 'network blocked'}).`
  );
}

/**
 * Default browser hybrid transport:
 * 1. Trystero 0.27 WebRTC for cross-device internet multiplayer (with multi-CDN fallback).
 * 2. BroadcastChannel bridge for instant <5ms same-browser multi-tab connectivity.
 */
export async function createTrysteroTransport(roomCode, onStatus = () => {}) {
  const localTabId = `tab_${Math.random().toString(36).slice(2, 10)}`;
  const joinCbs = new Set();
  const leaveCbs = new Set();
  const msgCbs = new Set();
  const errCbs = new Set();
  const knownPeers = new Set();
  const rtcUnsubs = [];

  let bc = null;
  let rtcRoom = null;
  let rtcAction = null;
  let rtcSelfPeerId = null;
  let transportLabel = 'Local tabs only';

  const emitJoin = (prefixedId) => {
    if (knownPeers.has(prefixedId)) return;
    knownPeers.add(prefixedId);
    joinCbs.forEach((cb) => cb(prefixedId));
  };

  const emitLeave = (prefixedId) => {
    if (!knownPeers.has(prefixedId)) return;
    knownPeers.delete(prefixedId);
    leaveCbs.forEach((cb) => cb(prefixedId));
  };

  const emitMsg = (data, prefixedId) => {
    msgCbs.forEach((cb) => cb(data, prefixedId));
  };

  // 1. Same-browser BroadcastChannel bridge (instant tab-to-tab testing on one device)
  if (typeof BroadcastChannel !== 'undefined') {
    bc = new BroadcastChannel(`ultimatch-local-${roomCode}`);
    bc.onmessage = (event) => {
      const env = event.data;
      if (!env || env.from === localTabId) return;
      if (env.to && env.to !== localTabId) return;
      const peerKey = `bc:${env.from}`;
      if (env.kind === 'bc-join') {
        emitJoin(peerKey);
        bc.postMessage({ kind: 'bc-here', from: localTabId, to: env.from });
      } else if (env.kind === 'bc-here') {
        emitJoin(peerKey);
      } else if (env.kind === 'bc-leave') {
        emitLeave(peerKey);
      } else if (env.kind === 'bc-msg') {
        emitJoin(peerKey);
        emitMsg(env.data, peerKey);
      }
    };
    bc.postMessage({ kind: 'bc-join', from: localTabId });
  }

  // 2. Internet WebRTC via Trystero 0.27
  onStatus('Connecting to WebRTC signaling relays...');
  try {
    const { joinRoom, label } = await loadTrysteroModule();
    transportLabel = label;

    rtcRoom = joinRoom(
      {
        appId: APP_ID,
        identity: 'none',
      },
      `room-${roomCode}`
    );

    const self = await rtcRoom.getSelf();
    rtcSelfPeerId = `rtc:${self.peerId}`;
    rtcAction = rtcRoom.makeAction('um');

    rtcUnsubs.push(
      rtcRoom.onPeerJoin(({ peerId }) => emitJoin(`rtc:${peerId}`), { replay: true })
    );
    rtcUnsubs.push(rtcRoom.onPeerLeave(({ peerId }) => emitLeave(`rtc:${peerId}`)));
    rtcUnsubs.push(
      rtcRoom.onError((err) => {
        errCbs.forEach((cb) => cb(err));
      })
    );
    rtcUnsubs.push(
      rtcAction.onMessage((data, { peerId }) => {
        const key = `rtc:${peerId}`;
        emitJoin(key);
        emitMsg(data, key);
      })
    );
    onStatus(`Online via ${label}`);
  } catch (err) {
    // If BroadcastChannel exists, keep local tabs working while surfacing the WebRTC warning
    errCbs.forEach((cb) => cb(err));
    if (!bc) {
      throw err;
    }
    onStatus(`WebRTC unavailable (${err.message}); local same-browser tabs only`);
  }

  return {
    selfPeerId: rtcSelfPeerId || `bc:${localTabId}`,
    transportLabel,
    onPeerJoin(cb) {
      joinCbs.add(cb);
      for (const existing of knownPeers) {
        setTimeout(() => cb(existing), 0);
      }
      return () => joinCbs.delete(cb);
    },
    onPeerLeave(cb) {
      leaveCbs.add(cb);
      return () => leaveCbs.delete(cb);
    },
    onError(cb) {
      errCbs.add(cb);
      return () => errCbs.delete(cb);
    },
    onMessage(cb) {
      msgCbs.add(cb);
      return () => msgCbs.delete(cb);
    },
    async send(data, targetPeerId = null) {
      if (targetPeerId) {
        if (targetPeerId.startsWith('bc:')) {
          if (bc) {
            bc.postMessage({
              kind: 'bc-msg',
              from: localTabId,
              to: targetPeerId.slice(3),
              data,
            });
          }
          return;
        }
        if (targetPeerId.startsWith('rtc:') && rtcAction) {
          return rtcAction.send(data, { target: targetPeerId.slice(4) });
        }
        return;
      }

      // Broadcast over both channels
      if (bc) {
        bc.postMessage({ kind: 'bc-msg', from: localTabId, to: null, data });
      }
      if (rtcAction) {
        await rtcAction.send(data);
      }
    },
    async leave() {
      rtcUnsubs.forEach((fn) => {
        try {
          fn();
        } catch {
          // ignore
        }
      });
      rtcUnsubs.length = 0;

      if (bc) {
        try {
          bc.postMessage({ kind: 'bc-leave', from: localTabId });
          bc.close();
        } catch {
          // ignore
        }
        bc = null;
      }
      if (rtcRoom) {
        try {
          await rtcRoom.leave();
        } catch {
          // ignore
        }
        rtcRoom = null;
      }
    },
  };
}

/**
 * Storage helpers (gracefully no-op in Node tests unless custom storage is injected).
 */
function getDefaultStorage() {
  return {
    session: typeof sessionStorage !== 'undefined' ? sessionStorage : null,
    local: typeof localStorage !== 'undefined' ? localStorage : null,
  };
}

export function readTabSession(storage = getDefaultStorage()) {
  try {
    const raw = storage.session?.getItem(TAB_SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearTabSession(storage = getDefaultStorage()) {
  try {
    storage.session?.removeItem(TAB_SESSION_KEY);
  } catch {
    // ignore
  }
}

export function readHostBackup(roomCode, storage = getDefaultStorage()) {
  try {
    const raw = storage.local?.getItem(`${HOST_BACKUP_PREFIX}${roomCode}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || Date.now() - (parsed.savedAt || 0) > BACKUP_TTL_MS) {
      storage.local?.removeItem(`${HOST_BACKUP_PREFIX}${roomCode}`);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function readGuestSeatHint(roomCode, storage = getDefaultStorage()) {
  try {
    const raw = storage.local?.getItem(`${GUEST_SEAT_PREFIX}${roomCode}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || Date.now() - (parsed.savedAt || 0) > BACKUP_TTL_MS) {
      storage.local?.removeItem(`${GUEST_SEAT_PREFIX}${roomCode}`);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Authoritative Host / Guest Online Room Controller.
 */
export class OnlineRoomController {
  constructor(options = {}) {
    this.transportFactory = options.transportFactory || createTrysteroTransport;
    this.storage = options.storage || getDefaultStorage();
    this.rng = options.rng || Math.random;

    // Callbacks
    this.onLobbyUpdate = options.onLobbyUpdate || (() => {});
    this.onStateUpdate = options.onStateUpdate || (() => {});
    this.onPing = options.onPing || (() => {});
    this.onConnectionChange = options.onConnectionChange || (() => {});
    this.onToast = options.onToast || (() => {});
    this.onError = options.onError || (() => {});

    this.transport = null;
    this.roomCode = null;
    this.role = null; // 'host' | 'guest'
    this.clientId = null;
    this.playerName = '';
    this.status = 'idle'; // 'idle' | 'connecting' | 'lobby' | 'playing' | 'reconnecting'
    this.transportInfo = '';

    // Host-owned state
    this.seats = []; // Array<{ clientId, name, peerId, peerIds: Set<string>, connected, isHost }>
    this.rules = { ...DEFAULT_MULTIPLAYER_RULES };
    this.fullState = null;
    this.undoStack = [];
    this.seq = 0;

    // Guest-owned state
    this.hostPeerId = null;
    this.hostClientId = null;
    this.guestSynced = false;
    this.viewerIndex = -1;
    this.lastSeq = -1;
    this.unsubs = [];
    this.helloTimer = null;
  }

  _saveTabSession() {
    try {
      this.storage.session?.setItem(
        TAB_SESSION_KEY,
        JSON.stringify({
          roomCode: this.roomCode,
          role: this.role,
          clientId: this.clientId,
          playerName: this.playerName,
        })
      );
    } catch {
      // ignore
    }
  }

  _saveHostBackup() {
    if (this.role !== 'host' || !this.roomCode) return;
    try {
      this.storage.local?.setItem(
        `${HOST_BACKUP_PREFIX}${this.roomCode}`,
        JSON.stringify({
          roomCode: this.roomCode,
          hostClientId: this.clientId,
          seats: this.seats.map((s) => ({
            clientId: s.clientId,
            name: s.name,
            isHost: s.isHost,
          })),
          rules: this.rules,
          fullState: this.fullState,
          seq: this.seq,
          savedAt: Date.now(),
        })
      );
    } catch {
      // ignore
    }
  }

  _saveGuestSeatHint() {
    if (this.role !== 'guest' || !this.roomCode) return;
    try {
      this.storage.local?.setItem(
        `${GUEST_SEAT_PREFIX}${this.roomCode}`,
        JSON.stringify({
          roomCode: this.roomCode,
          clientId: this.clientId,
          playerName: this.playerName,
          savedAt: Date.now(),
        })
      );
    } catch {
      // ignore
    }
  }

  _setStatus(nextStatus, detail = '') {
    this.status = nextStatus;
    this.onConnectionChange({
      status: nextStatus,
      role: this.role,
      roomCode: this.roomCode,
      detail,
      transportInfo: this.transportInfo,
    });
  }

  /**
   * Create a brand-new Online room as Host, OR restore an existing Host room after refresh.
   */
  async hostRoom({ playerName, roomCode = null, rules = {}, restoreBackup = null } = {}) {
    await this.disconnect({ clearSession: false });

    const code = normalizeRoomCode(roomCode || restoreBackup?.roomCode || generateRoomCode(4));
    this.roomCode = code;
    this.role = 'host';
    this.playerName = (playerName || 'Host').trim() || 'Host';
    this.clientId = restoreBackup?.hostClientId || generateClientId();
    this.rules = { ...DEFAULT_MULTIPLAYER_RULES, ...(restoreBackup?.rules || rules) };
    this.fullState = restoreBackup?.fullState || null;
    this.undoStack = [];
    this.seq = restoreBackup?.seq || 0;

    if (restoreBackup?.seats?.length) {
      this.seats = restoreBackup.seats.map((s) => ({
        clientId: s.clientId,
        name: s.name,
        peerId: null,
        peerIds: new Set(),
        connected: s.clientId === this.clientId,
        isHost: Boolean(s.isHost),
      }));
    } else {
      this.seats = [
        {
          clientId: this.clientId,
          name: this.playerName,
          peerId: null,
          peerIds: new Set(),
          connected: true,
          isHost: true,
        },
      ];
    }

    this._setStatus('connecting', 'Opening online room...');
    this._saveTabSession();
    this._saveHostBackup();

    try {
      this.transport = await this.transportFactory(this.roomCode, (msg) => {
        this.transportInfo = msg;
        this._setStatus(this.status, msg);
      });
    } catch (err) {
      this._setStatus('idle');
      this.onError(`Could not open room: ${err.message || err}`);
      throw err;
    }

    this.transportInfo = this.transport.transportLabel || 'Connected';
    const hostSeat = this.seats.find((s) => s.clientId === this.clientId);
    if (hostSeat) {
      hostSeat.peerId = this.transport.selfPeerId;
      hostSeat.peerIds.add(this.transport.selfPeerId);
      hostSeat.connected = true;
    }
    this.viewerIndex = this.seats.findIndex((s) => s.clientId === this.clientId);

    this._attachHostListeners();
    this._setStatus(this.fullState ? 'playing' : 'lobby', `Room ${this.roomCode} ready`);

    // Announce presence to any already-waiting peers (crucial after a Host browser refresh!)
    this._safeSend({ type: 'host-announce', hostClientId: this.clientId, roomCode: this.roomCode });

    if (this.fullState) {
      this._emitHostView();
    } else {
      this._broadcastLobby();
    }

    return { roomCode: this.roomCode, clientId: this.clientId };
  }

  /**
   * Join an existing Online room as a Guest (or auto-rejoin after refresh).
   */
  async joinRoom({ roomCode, playerName, clientId = null } = {}) {
    await this.disconnect({ clearSession: false });

    const code = normalizeRoomCode(roomCode);
    if (code.length < 4) {
      throw new Error('Enter a valid 4-character room code.');
    }

    this.roomCode = code;
    this.role = 'guest';
    this.playerName = (playerName || 'Player').trim() || 'Player';
    this.clientId = clientId || generateClientId();
    this.hostPeerId = null;
    this.hostClientId = null;
    this.guestSynced = false;
    this.viewerIndex = -1;
    this.lastSeq = -1;

    this._setStatus('connecting', `Connecting to room ${code}...`);
    this._saveTabSession();
    this._saveGuestSeatHint();

    try {
      this.transport = await this.transportFactory(this.roomCode, (msg) => {
        this.transportInfo = msg;
        this._setStatus(this.status, msg);
      });
    } catch (err) {
      this._setStatus('idle');
      this.onError(`Could not join room: ${err.message || err}`);
      throw err;
    }

    this.transportInfo = this.transport.transportLabel || 'Connected';
    this._attachGuestListeners();

    // Send hello right away and keep retrying until Host confirms with lobby-sync or state-sync
    this._sendGuestHello();
    this.helloTimer = setInterval(() => {
      if (!this.guestSynced && this.transport) {
        this._sendGuestHello();
      }
    }, 1200);

    return { roomCode: this.roomCode, clientId: this.clientId };
  }

  /**
   * Disconnect cleanly from the room.
   */
  async disconnect({ clearSession = true } = {}) {
    if (this.helloTimer) {
      clearInterval(this.helloTimer);
      this.helloTimer = null;
    }
    this.unsubs.forEach((fn) => {
      try {
        if (typeof fn === 'function') fn();
      } catch {
        // ignore
      }
    });
    this.unsubs = [];

    if (this.transport) {
      try {
        await this.transport.leave();
      } catch {
        // ignore
      }
      this.transport = null;
    }

    if (clearSession) {
      clearTabSession(this.storage);
      if (this.role === 'host' && this.roomCode) {
        try {
          this.storage.local?.removeItem(`${HOST_BACKUP_PREFIX}${this.roomCode}`);
        } catch {
          // ignore
        }
      }
    }

    this.role = null;
    this.roomCode = null;
    this.hostPeerId = null;
    this.guestSynced = false;
    this.fullState = null;
    this.seats = [];
    this.viewerIndex = -1;
    this._setStatus('idle');
  }

  /* ========================================================================
     Host Listeners & Authoritative Game Logic
     ======================================================================== */
  _attachHostListeners() {
    this.unsubs.push(
      this.transport.onPeerJoin((peerId) => {
        this._safeSend(
          { type: 'host-announce', hostClientId: this.clientId, roomCode: this.roomCode },
          peerId
        );
      })
    );

    this.unsubs.push(
      this.transport.onPeerLeave((peerId) => {
        const seat = this.seats.find((s) => s.peerIds?.has(peerId) || s.peerId === peerId);
        if (!seat) return;
        seat.peerIds?.delete(peerId);
        if (seat.peerIds && seat.peerIds.size > 0) {
          seat.peerId = [...seat.peerIds][0];
          return;
        }
        seat.connected = false;
        seat.peerId = null;
        this.onToast(`${seat.name} disconnected (they can refresh to rejoin).`);
        if (this.fullState) {
          this._broadcastGameState();
        } else {
          this._broadcastLobby();
        }
      })
    );

    this.unsubs.push(
      this.transport.onError((err) => {
        this.onError(err?.message || 'Peer connection warning.');
      })
    );

    this.unsubs.push(
      this.transport.onMessage((msg, peerId) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'hello') {
          this._handleHostHello(msg, peerId);
        } else if (msg.type === 'action') {
          this._handleHostAction(msg.clientId, msg.action, peerId);
        } else if (msg.type === 'ping') {
          this._handleHostPing(msg.clientId, msg.target);
        }
      })
    );
  }

  _handleHostHello(msg, peerId) {
    const incomingId = String(msg.clientId || '').trim();
    const incomingName = String(msg.name || 'Player').trim().slice(0, 18) || 'Player';
    if (!incomingId) return;

    // Existing seat reconnecting (or second channel like WebRTC + BroadcastChannel for same tab)
    const existingIdx = this.seats.findIndex((s) => s.clientId === incomingId);
    if (existingIdx !== -1) {
      const seat = this.seats[existingIdx];
      if (!seat.peerIds) seat.peerIds = new Set();
      seat.peerIds.add(peerId);
      // Prefer WebRTC peerId when available, otherwise use whatever connected
      if (!seat.peerId || peerId.startsWith('rtc:')) {
        seat.peerId = peerId;
      }
      seat.connected = true;
      if (!this.fullState && incomingName) {
        seat.name = incomingName;
      }
      this._saveHostBackup();

      if (this.fullState) {
        this._sendStateToSeat(existingIdx, peerId);
        this._broadcastGameState();
      } else {
        this._broadcastLobby(peerId);
      }
      return;
    }

    if (this.fullState) {
      this._safeSend(
        { type: 'error', message: 'This game is already in progress. Ask the host for a new deal!' },
        peerId
      );
      return;
    }

    if (this.seats.length >= MAX_PLAYERS) {
      this._safeSend({ type: 'error', message: 'Room is full (max 5 players).' }, peerId);
      return;
    }

    this.seats.push({
      clientId: incomingId,
      name: incomingName,
      peerId,
      peerIds: new Set([peerId]),
      connected: true,
      isHost: false,
    });
    this._saveHostBackup();
    this.onToast(`${incomingName} joined room ${this.roomCode}!`);
    this._broadcastLobby(peerId);
  }

  updateLobbyRules(rules) {
    if (this.role !== 'host' || this.fullState) return;
    this.rules = { ...DEFAULT_MULTIPLAYER_RULES, ...rules };
    this._saveHostBackup();
    this._broadcastLobby();
  }

  startOnlineGame(rulesOverride = null) {
    if (this.role !== 'host') {
      throw new Error('Only the room host can deal the game.');
    }
    if (this.seats.length < 2) {
      throw new Error('Need at least 2 players in the room to deal.');
    }
    if (rulesOverride) {
      this.rules = { ...DEFAULT_MULTIPLAYER_RULES, ...rulesOverride };
    }

    this.fullState = createMultiplayerGame({
      playerCount: this.seats.length,
      playerNames: this.seats.map((s) => s.name),
      playerIds: this.seats.map((s) => s.clientId),
      rules: this.rules,
      rng: this.rng,
    });
    this.undoStack = [];
    this.seq += 1;
    this._setStatus('playing', `Room ${this.roomCode} live`);
    this._saveHostBackup();
    this._broadcastGameState();
  }

  returnToLobby() {
    if (this.role !== 'host') return;
    this.fullState = null;
    this.undoStack = [];
    this.seq += 1;
    this._setStatus('lobby', `Room ${this.roomCode} lobby`);
    this._saveHostBackup();
    this._broadcastLobby();
  }

  _handleHostAction(actorClientId, action, replyPeerId = null) {
    if (!this.fullState || !action) return;
    const actorIndex = this.seats.findIndex((s) => s.clientId === actorClientId);
    if (actorIndex === -1) return;

    try {
      let next = null;
      const s = this.fullState;

      switch (action.kind) {
        case 'donate': {
          next = donateToAltaHandForPlayer(s, actorIndex, action.cardId, this.rng);
          break;
        }
        case 'tradeOffer': {
          next = setTradeOffer(s, actorIndex, action.cardId ?? null, action.vibe ?? null);
          break;
        }
        case 'executeTrade': {
          if (actorIndex !== s.currentPlayerIndex) {
            throw new Error('Only the active player can complete a trade.');
          }
          this.undoStack.push(s);
          next = executeTrade(s, {
            partnerIndex: action.partnerIndex,
            giveCardId: action.giveCardId ?? null,
          });
          break;
        }
        case 'playMove': {
          if (actorIndex !== s.currentPlayerIndex) {
            throw new Error('Wait for your turn to make a match.');
          }
          this.undoStack.push(s);
          next = playMove(
            s,
            {
              handCardIds: action.handCardIds || [],
              altaCardIds: action.altaCardIds || [],
              targetRow: action.targetRow,
              targetCol: action.targetCol,
            },
            this.rng
          );
          break;
        }
        case 'pass': {
          if (actorIndex !== s.currentPlayerIndex) {
            throw new Error('Wait for your turn to pass.');
          }
          this.undoStack.push(s);
          next = passTurn(s, this.rng);
          break;
        }
        case 'resolveReward': {
          if (s.pendingUltimatchReward?.playerIndex !== actorIndex) {
            throw new Error('Only the player who scored the Ultimatch chooses the reward.');
          }
          this.undoStack.push(s);
          next = resolveUltimatchReward(s, action.keepCardId);
          break;
        }
        case 'undo': {
          if (actorIndex !== 0) {
            throw new Error('Only the host can undo moves in an online room.');
          }
          if (this.undoStack.length === 0) return;
          next = this.undoStack.pop();
          break;
        }
        default:
          throw new Error(`Unknown action: ${action.kind}`);
      }

      this.fullState = next;
      this.seq += 1;
      this._saveHostBackup();
      this._broadcastGameState();
    } catch (err) {
      const message = err?.message || 'Action could not be completed.';
      if (replyPeerId) {
        this._safeSend({ type: 'error', message }, replyPeerId);
      } else {
        this.onError(message);
      }
    }
  }

  _handleHostPing(actorClientId, target) {
    const actorIndex = this.seats.findIndex((s) => s.clientId === actorClientId);
    if (actorIndex === -1 || !target) return;
    const payload = {
      type: 'ping-broadcast',
      fromPlayerIndex: actorIndex,
      fromName: this.seats[actorIndex].name,
      target,
    };
    this.onPing(payload);
    this._safeSend(payload);
  }

  _publicSeatsSnapshot() {
    return this.seats.map((s) => ({
      clientId: s.clientId,
      name: s.name,
      connected: s.connected,
      isHost: s.isHost,
    }));
  }

  _broadcastLobby(targetPeerId = null) {
    const seatsSnapshot = this._publicSeatsSnapshot();
    const localLobby = {
      type: 'lobby-sync',
      roomCode: this.roomCode,
      hostClientId: this.clientId,
      seats: seatsSnapshot,
      rules: this.rules,
      viewerIndex: this.viewerIndex,
      isHost: true,
    };
    this.onLobbyUpdate(localLobby);

    const wirePayload = {
      type: 'lobby-sync',
      roomCode: this.roomCode,
      hostClientId: this.clientId,
      seats: seatsSnapshot,
      rules: this.rules,
    };
    if (targetPeerId) {
      this._safeSend(wirePayload, targetPeerId);
    }
    this._safeSend(wirePayload);
  }

  _emitHostView() {
    if (!this.fullState) return;
    const sanitized = sanitizeStateForPlayer(this.fullState, this.viewerIndex);
    this.onStateUpdate({
      roomCode: this.roomCode,
      seats: this._publicSeatsSnapshot(),
      viewerIndex: this.viewerIndex,
      isHost: true,
      canUndo: this.undoStack.length > 0,
      state: sanitized,
      seq: this.seq,
    });
  }

  _sendStateToSeat(seatIdx, explicitPeerId = null) {
    const seat = this.seats[seatIdx];
    const destPeerId = explicitPeerId || seat?.peerId;
    if (!seat || !seat.connected || !destPeerId || seat.clientId === this.clientId) return;
    const sanitized = sanitizeStateForPlayer(this.fullState, seatIdx);
    this._safeSend(
      {
        type: 'state-sync',
        roomCode: this.roomCode,
        hostClientId: this.clientId,
        seats: this._publicSeatsSnapshot(),
        viewerIndex: seatIdx,
        state: sanitized,
        seq: this.seq,
      },
      destPeerId
    );
  }

  _broadcastGameState() {
    this._emitHostView();
    for (let i = 0; i < this.seats.length; i++) {
      this._sendStateToSeat(i);
    }
  }

  /* ========================================================================
     Guest Listeners & Intents
     ======================================================================== */
  _attachGuestListeners() {
    this.unsubs.push(
      this.transport.onPeerJoin((peerId) => {
        this._safeSend(
          { type: 'hello', clientId: this.clientId, name: this.playerName },
          peerId
        );
      })
    );

    this.unsubs.push(
      this.transport.onPeerLeave((peerId) => {
        if (peerId === this.hostPeerId) {
          this.hostPeerId = null;
          this.guestSynced = false;
          this._setStatus('reconnecting', 'Host disconnected — waiting to reconnect...');
          this.onToast('Reconnecting to host...');
        }
      })
    );

    this.unsubs.push(
      this.transport.onError((err) => {
        this.onError(err?.message || 'Peer connection warning.');
      })
    );

    this.unsubs.push(
      this.transport.onMessage((msg, peerId) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'host-announce') {
          this.hostPeerId = peerId;
          this.hostClientId = msg.hostClientId;
          this._safeSend(
            { type: 'hello', clientId: this.clientId, name: this.playerName },
            peerId
          );
        } else if (msg.type === 'lobby-sync') {
          this.hostPeerId = peerId;
          this.hostClientId = msg.hostClientId;
          this.guestSynced = true;
          this.seats = msg.seats || [];
          this.rules = msg.rules || this.rules;
          this.viewerIndex = this.seats.findIndex((s) => s.clientId === this.clientId);
          this._setStatus('lobby', `Connected to room ${this.roomCode}`);
          this.onLobbyUpdate({
            roomCode: this.roomCode,
            hostClientId: this.hostClientId,
            seats: this.seats,
            rules: this.rules,
            viewerIndex: this.viewerIndex,
            isHost: false,
          });
        } else if (msg.type === 'state-sync') {
          this.hostPeerId = peerId;
          this.hostClientId = msg.hostClientId;
          this.guestSynced = true;
          this.seats = msg.seats || [];
          this.viewerIndex = msg.viewerIndex;
          if (msg.seq >= this.lastSeq) {
            this.lastSeq = msg.seq;
          }
          this._setStatus('playing', `Connected to room ${this.roomCode}`);
          this.onStateUpdate({
            roomCode: this.roomCode,
            seats: this.seats,
            viewerIndex: this.viewerIndex,
            isHost: false,
            canUndo: false,
            state: msg.state,
            seq: msg.seq,
          });
        } else if (msg.type === 'ping-broadcast') {
          this.onPing(msg);
        } else if (msg.type === 'error') {
          this.onError(msg.message || 'Room error.');
        }
      })
    );
  }

  _sendGuestHello() {
    this._safeSend(
      { type: 'hello', clientId: this.clientId, name: this.playerName },
      this.hostPeerId || null
    );
  }

  /* ========================================================================
     Unified Local Action Dispatch (works identically for Host and Guest)
     ======================================================================== */
  sendAction(action) {
    if (this.role === 'host') {
      this._handleHostAction(this.clientId, action, null);
      return;
    }
    if (!this.hostPeerId) {
      this.onError('Still reconnecting to host — please wait a moment.');
      return;
    }
    this._safeSend(
      { type: 'action', clientId: this.clientId, action },
      this.hostPeerId
    );
  }

  sendPing(target) {
    if (this.role === 'host') {
      this._handleHostPing(this.clientId, target);
      return;
    }
    if (!this.hostPeerId) return;
    this._safeSend(
      { type: 'ping', clientId: this.clientId, target },
      this.hostPeerId
    );
  }

  _safeSend(payload, targetPeerId = null) {
    if (!this.transport) return;
    Promise.resolve(this.transport.send(payload, targetPeerId)).catch(() => {
      // Ignore transient send errors when a peer disconnects mid-flight
    });
  }
}
