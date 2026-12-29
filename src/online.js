/**
 * Ultimatch Online Multiplayer — Zero-Backend WebRTC Room Controller (Trystero 0.27)
 *
 * Host-authoritative peer-to-peer architecture tailored for static GitHub Pages:
 * - No backend servers, accounts, or API keys required.
 * - Uses Trystero 0.27 (encrypted multi-relay WebRTC signaling) loaded lazily on demand.
 * - Host runs the pure rules engine (`src/engine.js`) and sends each player a sanitized state
 *   containing only the public board + that player's private hand.
 * - Supports browser refresh recovery for BOTH guests and the host via sessionStorage/localStorage.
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

export const TRYSTERO_CDN_URL = 'https://cdn.jsdelivr.net/npm/trystero@0.27.0/+esm';
const APP_ID = 'ultimatch-web-v1';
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

/**
 * Default browser Trystero 0.27 transport factory.
 * Loaded dynamically so Solitaire & Pass & Play make zero external network requests.
 */
export async function createTrysteroTransport(roomCode) {
  const mod = await import(TRYSTERO_CDN_URL);
  const joinRoom = mod.joinRoom;
  if (typeof joinRoom !== 'function') {
    throw new Error('Failed to load WebRTC peer transport.');
  }

  const room = joinRoom(
    {
      appId: APP_ID,
      // Fresh per-tab ephemeral WebRTC identity so even 2 tabs on 1 device work seamlessly;
      // persistent player seats are tracked via our session/local clientId tokens.
      identity: 'none',
    },
    `room-${roomCode}`
  );

  const self = await room.getSelf();
  const action = room.makeAction('um');

  return {
    selfPeerId: self.peerId,
    onPeerJoin(cb) {
      return room.onPeerJoin(({ peerId }) => cb(peerId), { replay: true });
    },
    onPeerLeave(cb) {
      return room.onPeerLeave(({ peerId }) => cb(peerId));
    },
    onError(cb) {
      return room.onError((err) => cb(err));
    },
    onMessage(cb) {
      return action.onMessage((data, { peerId }) => cb(data, peerId));
    },
    async send(data, targetPeerId = null) {
      if (targetPeerId) {
        return action.send(data, { target: targetPeerId });
      }
      return action.send(data);
    },
    async leave() {
      await room.leave();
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

    // Host-owned state
    this.seats = []; // Array<{ clientId, name, peerId, connected, isHost }>
    this.rules = { ...DEFAULT_MULTIPLAYER_RULES };
    this.fullState = null;
    this.undoStack = [];
    this.seq = 0;

    // Guest-owned state
    this.hostPeerId = null;
    this.hostClientId = null;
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
        connected: s.clientId === this.clientId,
        isHost: Boolean(s.isHost),
      }));
    } else {
      this.seats = [
        {
          clientId: this.clientId,
          name: this.playerName,
          peerId: null,
          connected: true,
          isHost: true,
        },
      ];
    }

    this._setStatus('connecting', 'Opening online room...');
    this._saveTabSession();
    this._saveHostBackup();

    try {
      this.transport = await this.transportFactory(this.roomCode);
    } catch (err) {
      this._setStatus('idle');
      this.onError(`Could not open room: ${err.message || err}`);
      throw err;
    }

    // Bind host's own peerId
    const hostSeat = this.seats.find((s) => s.clientId === this.clientId);
    if (hostSeat) {
      hostSeat.peerId = this.transport.selfPeerId;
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
    this.viewerIndex = -1;
    this.lastSeq = -1;

    this._setStatus('connecting', `Joining room ${code}...`);
    this._saveTabSession();
    this._saveGuestSeatHint();

    try {
      this.transport = await this.transportFactory(this.roomCode);
    } catch (err) {
      this._setStatus('idle');
      this.onError(`Could not join room: ${err.message || err}`);
      throw err;
    }

    this._attachGuestListeners();

    // Send hello right away and periodically until Host replies
    this._sendGuestHello();
    this.helloTimer = setInterval(() => {
      if (!this.hostPeerId && this.transport) {
        this._sendGuestHello();
      }
    }, 1800);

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
        const seat = this.seats.find((s) => s.peerId === peerId);
        if (!seat) return;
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

    // Existing seat reconnecting (e.g., after a browser refresh or Host refresh!)
    const existingIdx = this.seats.findIndex((s) => s.clientId === incomingId);
    if (existingIdx !== -1) {
      const seat = this.seats[existingIdx];
      seat.peerId = peerId;
      seat.connected = true;
      if (!this.fullState && incomingName) {
        seat.name = incomingName;
      }
      this._saveHostBackup();

      if (this.fullState) {
        this._sendStateToSeat(existingIdx);
        this._broadcastGameState();
      } else {
        this._broadcastLobby();
      }
      return;
    }

    // New player attempting to join after game already started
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
      connected: true,
      isHost: false,
    });
    this._saveHostBackup();
    this.onToast(`${incomingName} joined room ${this.roomCode}!`);
    this._broadcastLobby();
  }

  /**
   * Host updates lobby rules before dealing.
   */
  updateLobbyRules(rules) {
    if (this.role !== 'host' || this.fullState) return;
    this.rules = { ...DEFAULT_MULTIPLAYER_RULES, ...rules };
    this._saveHostBackup();
    this._broadcastLobby();
  }

  /**
   * Host starts or redeals the multiplayer game for all seated players.
   */
  startOnlineGame(rulesOverride = null) {
    if (this.role !== 'host') {
      throw new Error('Only the room host can deal the game.');
    }
    if (this.seats.length < 2) {
      throw new Error('Wait for at least 1 other player to join (2–5 players).');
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

  /**
   * Host returns room to lobby (e.g., to add/remove players).
   */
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

  _broadcastLobby() {
    const lobby = {
      type: 'lobby-sync',
      roomCode: this.roomCode,
      hostClientId: this.clientId,
      seats: this._publicSeatsSnapshot(),
      rules: this.rules,
      viewerIndex: this.viewerIndex,
      isHost: true,
    };
    this.onLobbyUpdate(lobby);
    this._safeSend({
      type: 'lobby-sync',
      roomCode: this.roomCode,
      hostClientId: this.clientId,
      seats: lobby.seats,
      rules: this.rules,
    });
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

  _sendStateToSeat(seatIdx) {
    const seat = this.seats[seatIdx];
    if (!seat || !seat.connected || !seat.peerId || seat.clientId === this.clientId) return;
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
      seat.peerId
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
        // Send hello to newly seen peers so we find the Host immediately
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
    this._safeSend({ type: 'hello', clientId: this.clientId, name: this.playerName });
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
