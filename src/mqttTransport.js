/**
 * Zero-Dependency Encrypted MQTT-over-WSS Transport for GitHub Pages
 *
 * Designed for seamless mobile & desktop multiplayer:
 * - Standard HTTPS WebSockets across redundant public brokers (EMQX, HiveMQ, Mosquitto).
 * - Zero external CDN imports — runs 100% natively from GitHub Pages.
 * - Supports BOTH live ephemeral messages (`RETAIN = 0`) AND broker-retained state slots
 *   (`RETAIN = 1`) so guests & hosts stay in sync even when mobile OSes freeze background
 *   browsers (including testing two browsers on the same phone!) or when devices wake/refresh.
 * - End-to-end AES-256-GCM encrypted per room code via Web Crypto.
 * - Same-browser BroadcastChannel bridge for instant <5ms multi-tab play.
 */

export const DEFAULT_MQTT_BROKERS = Object.freeze([
  { name: 'EMQX', url: 'wss://broker.emqx.io:8084/mqtt' },
  { name: 'HiveMQ', url: 'wss://broker.hivemq.com:8884/mqtt' },
  { name: 'Mosquitto', url: 'wss://test.mosquitto.org:8081/mqtt' },
]);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const PINGREQ_PACKET = new Uint8Array([0xc0, 0x00]);
const DISCONNECT_PACKET = new Uint8Array([0xe0, 0x00]);
const PROTOCOL_MQTT_311 = new Uint8Array([0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04]);

/* ==========================================================================
   Minimal Standards-Compliant MQTT 3.1.1 Binary Codec
   ========================================================================== */
function encodeVarInt(n) {
  const bytes = [];
  let val = n;
  do {
    let digit = val & 0x7f;
    val >>>= 7;
    if (val > 0) digit |= 0x80;
    bytes.push(digit);
  } while (val > 0);
  return bytes;
}

function encodeUtf8Prefixed(str) {
  const raw = textEncoder.encode(str);
  const out = new Uint8Array(2 + raw.length);
  out[0] = (raw.length >>> 8) & 0xff;
  out[1] = raw.length & 0xff;
  out.set(raw, 2);
  return out;
}

function buildPacket(headerByte, chunks) {
  let bodyLen = 0;
  for (const c of chunks) bodyLen += c.length;
  const remBytes = encodeVarInt(bodyLen);
  const out = new Uint8Array(1 + remBytes.length + bodyLen);
  out[0] = headerByte;
  out.set(remBytes, 1);
  let offset = 1 + remBytes.length;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export function encodeConnect(clientId, keepAliveSec = 45) {
  const flags = new Uint8Array([0x02, (keepAliveSec >>> 8) & 0xff, keepAliveSec & 0xff]);
  const idBytes = encodeUtf8Prefixed(clientId);
  return buildPacket(0x10, [PROTOCOL_MQTT_311, flags, idBytes]);
}

export function encodeSubscribe(packetId, topicFilter) {
  const pid = new Uint8Array([(packetId >>> 8) & 0xff, packetId & 0xff]);
  const topicBytes = encodeUtf8Prefixed(topicFilter);
  const qos = new Uint8Array([0x00]);
  return buildPacket(0x82, [pid, topicBytes, qos]);
}

export function encodePublish(topic, payloadText, retain = false) {
  const headerByte = retain ? 0x31 : 0x30;
  const topicBytes = encodeUtf8Prefixed(topic);
  const payloadBytes = payloadText ? textEncoder.encode(payloadText) : new Uint8Array(0);
  return buildPacket(headerByte, [topicBytes, payloadBytes]);
}

/**
 * Stateful streaming MQTT packet decoder (handles coalesced & split WebSocket frames).
 */
export function createPacketDecoder(onPacket) {
  let buf = new Uint8Array(0);

  return function push(chunk) {
    const incoming = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    if (incoming.length === 0) return;

    const merged = new Uint8Array(buf.length + incoming.length);
    merged.set(buf, 0);
    merged.set(incoming, buf.length);
    buf = merged;

    while (buf.length >= 2) {
      const header = buf[0];
      const typeCode = header >>> 4;

      let multiplier = 1;
      let remLen = 0;
      let idx = 1;
      let completeVarInt = false;
      while (idx < buf.length && idx <= 4) {
        const encoded = buf[idx++];
        remLen += (encoded & 0x7f) * multiplier;
        if ((encoded & 0x80) === 0) {
          completeVarInt = true;
          break;
        }
        multiplier *= 128;
      }

      if (!completeVarInt) {
        if (idx > 4) buf = new Uint8Array(0);
        return;
      }

      const totalLen = idx + remLen;
      if (buf.length < totalLen) return;

      const body = buf.subarray(idx, totalLen);
      buf = buf.subarray(totalLen);

      if (typeCode === 2 && body.length >= 2) {
        onPacket({ type: 'connack', code: body[1] });
      } else if (typeCode === 9 && body.length >= 2) {
        onPacket({ type: 'suback', packetId: (body[0] << 8) | body[1] });
      } else if (typeCode === 13) {
        onPacket({ type: 'pingresp' });
      } else if (typeCode === 3 && body.length >= 2) {
        const topicLen = (body[0] << 8) | body[1];
        let pos = 2 + topicLen;
        if (pos <= body.length) {
          const topic = textDecoder.decode(body.subarray(2, pos));
          const qos = (header >>> 1) & 0x03;
          const retain = (header & 0x01) === 1;
          if (qos > 0) pos += 2;
          if (pos <= body.length) {
            const payload = textDecoder.decode(body.subarray(pos));
            onPacket({ type: 'publish', topic, payload, retain });
          }
        }
      }
    }
  };
}

/* ==========================================================================
   Lightweight AES-256-GCM Room Payload Encryption (Web Crypto)
   ========================================================================== */
function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export async function deriveRoomCrypto(roomCode) {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    return {
      topic: `ultimatch/v3/r/${roomCode}`,
      encrypt: async (obj) => JSON.stringify({ p: obj }),
      decrypt: async (str) => {
        const parsed = JSON.parse(str);
        return parsed?.p ?? null;
      },
    };
  }

  const secretMaterial = textEncoder.encode(`ultimatch-room-e2e-v3:${roomCode}`);
  const hashBuf = await crypto.subtle.digest('SHA-256', secretMaterial);
  const hashBytes = new Uint8Array(hashBuf);
  const topicSuffix = Array.from(hashBytes.slice(0, 8))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  const key = await crypto.subtle.importKey(
    'raw',
    hashBuf,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );

  return {
    topic: `ultimatch/v3/r/${topicSuffix}`,
    async encrypt(obj) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plaintext = textEncoder.encode(JSON.stringify(obj));
      const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
      return JSON.stringify({
        v: 3,
        iv: bytesToBase64(iv),
        ct: bytesToBase64(new Uint8Array(cipherBuf)),
      });
    },
    async decrypt(str) {
      if (!str) return null;
      const parsed = JSON.parse(str);
      if (parsed?.v !== 3 || !parsed.iv || !parsed.ct) return null;
      const iv = base64ToBytes(parsed.iv);
      const ct = base64ToBytes(parsed.ct);
      const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
      return JSON.parse(textDecoder.decode(plainBuf));
    },
  };
}

/* ==========================================================================
   Redundant Multi-Broker Encrypted WSS + Retained Slots + BroadcastChannel
   ========================================================================== */
export async function createMqttRelayTransport(
  roomCode,
  onStatus = () => {},
  brokers = DEFAULT_MQTT_BROKERS
) {
  const selfPeerId = `p_${Math.random().toString(36).slice(2, 12)}`;
  const cryptoCtx = await deriveRoomCrypto(roomCode);
  const baseTopic = cryptoCtx.topic;
  const subFilter = `${baseTopic}/#`;
  const liveTopic = `${baseTopic}/live`;

  const joinCbs = new Set();
  const leaveCbs = new Set();
  const msgCbs = new Set();
  const errCbs = new Set();

  // Buffer early incoming messages until the controller attaches its `onMessage` listener!
  const earlyMsgQueue = [];
  const retainedCache = new Map(); // slotKey -> { topic, encryptedText } for re-publish on reconnect
  const slotVersions = new Map(); // slotKey -> monotonically increasing version to prevent async races
  const peerLastSeen = new Map(); // peerId -> timestamp
  const seenMsgIds = new Set();
  const seenOrder = [];
  let closed = false;
  let msgSeq = 0;

  const brokerStates = brokers.map((b) => ({
    name: b.name,
    url: b.url,
    ws: null,
    ready: false,
    reconnectTimer: null,
    pingTimer: null,
    pongTimer: null,
    backoffMs: 1500,
    lastRx: 0,
  }));

  let bc = null;

  const getConnectedNames = () => brokerStates.filter((b) => b.ready).map((b) => b.name);

  const reportStatus = () => {
    const names = getConnectedNames();
    if (names.length > 0) {
      onStatus(`Live via ${names.join(' + ')}`);
    } else if (!closed) {
      onStatus('Connecting to live relay...');
    }
  };

  const rememberMsgId = (id) => {
    if (!id) return true;
    if (seenMsgIds.has(id)) return false;
    seenMsgIds.add(id);
    seenOrder.push(id);
    if (seenOrder.length > 800) {
      const oldest = seenOrder.shift();
      seenMsgIds.delete(oldest);
    }
    return true;
  };

  const touchPeer = (peerId) => {
    if (!peerId || peerId === selfPeerId) return;
    const isNew = !peerLastSeen.has(peerId);
    peerLastSeen.set(peerId, Date.now());
    if (isNew) {
      joinCbs.forEach((cb) => cb(peerId));
    }
  };

  const dropPeer = (peerId) => {
    if (!peerLastSeen.has(peerId)) return;
    peerLastSeen.delete(peerId);
    leaveCbs.forEach((cb) => cb(peerId));
  };

  const dispatchMessage = (data, fromPeerId) => {
    if (msgCbs.size === 0) {
      earlyMsgQueue.push({ data, fromPeerId });
      return;
    }
    msgCbs.forEach((cb) => cb(data, fromPeerId));
  };

  const handleEnvelope = (env) => {
    if (!env || typeof env !== 'object') return;
    if (!env.from || env.from === selfPeerId) return;
    if (env.to && env.to !== selfPeerId) return;
    // Ignore stale retained messages older than 12 hours from old rooms
    if (env.ts && Date.now() - env.ts > 12 * 60 * 60 * 1000) return;
    if (!rememberMsgId(env.id)) return;

    if (env.kind === 'bye') {
      dropPeer(env.from);
      return;
    }

    touchPeer(env.from);

    if (env.kind === 'join') {
      publishEnvelope({ kind: 'here', to: env.from });
      return;
    }

    if (env.kind === 'here' || env.kind === 'hb') {
      return;
    }

    if (env.kind === 'msg') {
      dispatchMessage(env.data, env.from);
    }
  };

  const sendPacketToReadyBrokers = (packet) => {
    for (const b of brokerStates) {
      if (b.ready && b.ws && b.ws.readyState === 1) {
        try {
          b.ws.send(packet);
        } catch {
          // ignore
        }
      }
    }
  };

  const publishEnvelope = async ({ kind, to = null, data = null, retainSlot = null }) => {
    if (closed) return;

    let slotVer = 0;
    if (retainSlot) {
      slotVer = (slotVersions.get(retainSlot) || 0) + 1;
      slotVersions.set(retainSlot, slotVer);
    }

    // Clearing a retained slot (0-byte retained publish per MQTT spec)
    if (retainSlot && data === null && kind === 'clear-slot') {
      const slotTopic = `${baseTopic}/s/${retainSlot}`;
      retainedCache.delete(retainSlot);
      sendPacketToReadyBrokers(encodePublish(slotTopic, '', true));
      return;
    }

    const env = {
      id: `${selfPeerId}_${++msgSeq}_${Date.now().toString(36)}`,
      kind,
      from: selfPeerId,
      to,
      data,
      ts: Date.now(),
    };
    rememberMsgId(env.id);

    // 1. Instant same-browser tab delivery
    if (bc) {
      try {
        bc.postMessage(env);
      } catch {
        // ignore
      }
    }

    // 2. Encrypt once and publish to all ready WSS brokers
    let encryptedText;
    try {
      encryptedText = await cryptoCtx.encrypt(env);
    } catch {
      return;
    }

    if (closed) return;
    if (retainSlot && slotVersions.get(retainSlot) !== slotVer) return;

    const targetTopic = retainSlot ? `${baseTopic}/s/${retainSlot}` : liveTopic;
    const isRetained = Boolean(retainSlot);

    if (retainSlot) {
      retainedCache.set(retainSlot, { topic: targetTopic, encryptedText });
    }

    sendPacketToReadyBrokers(encodePublish(targetTopic, encryptedText, isRetained));
  };

  // Same-browser BroadcastChannel bridge
  if (typeof BroadcastChannel !== 'undefined') {
    bc = new BroadcastChannel(`ultimatch-local-${roomCode}`);
    bc.onmessage = (event) => handleEnvelope(event.data);
  }

  let resolveFirstReady;
  const firstReadyPromise = new Promise((resolve) => {
    resolveFirstReady = resolve;
  });

  const connectBroker = (b) => {
    if (closed) return;
    if (b.reconnectTimer) {
      clearTimeout(b.reconnectTimer);
      b.reconnectTimer = null;
    }

    let ws;
    try {
      ws = new WebSocket(b.url, ['mqtt']);
      ws.binaryType = 'arraybuffer';
    } catch {
      scheduleReconnect(b);
      return;
    }
    b.ws = ws;
    b.ready = false;

    const decoder = createPacketDecoder((pkt) => {
      if (closed) return;
      b.lastRx = Date.now();
      if (pkt.type === 'pingresp') {
        if (b.pongTimer) {
          clearTimeout(b.pongTimer);
          b.pongTimer = null;
        }
        return;
      }
      if (pkt.type === 'connack') {
        if (pkt.code === 0) {
          try {
            ws.send(encodeSubscribe(1, subFilter));
          } catch {
            // ignore
          }
        } else {
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
      } else if (pkt.type === 'suback') {
        b.ready = true;
        b.backoffMs = 1500;
        reportStatus();
        resolveFirstReady(true);
        // Re-publish any retained slots owned by this client onto the newly connected broker
        for (const entry of retainedCache.values()) {
          try {
            ws.send(encodePublish(entry.topic, entry.encryptedText, true));
          } catch {
            // ignore
          }
        }
        publishEnvelope({ kind: 'join' });
      } else if (pkt.type === 'publish' && pkt.topic.startsWith(baseTopic)) {
        if (!pkt.payload) return; // 0-byte retained clear packet
        cryptoCtx
          .decrypt(pkt.payload)
          .then((env) => {
            if (env) handleEnvelope(env);
          })
          .catch(() => {
            // Ignore malformed or mismatched-key payloads
          });
      }
    });

    ws.onopen = () => {
      if (closed) {
        ws.close();
        return;
      }
      const mqttClientId = `um_${selfPeerId}_${Math.random().toString(36).slice(2, 6)}`;
      try {
        ws.send(encodeConnect(mqttClientId, 45));
      } catch {
        // ignore
      }
      b.pingTimer = setInterval(() => {
        if (ws.readyState === 1) {
          try {
            ws.send(PINGREQ_PACKET);
          } catch {
            // ignore
          }
        }
      }, 22000);
    };

    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        decoder(new Uint8Array(event.data));
      } else if (event.data instanceof Blob) {
        event.data.arrayBuffer().then((ab) => decoder(new Uint8Array(ab)));
      }
    };

    ws.onerror = () => {};

    ws.onclose = () => {
      b.ready = false;
      if (b.pingTimer) {
        clearInterval(b.pingTimer);
        b.pingTimer = null;
      }
      if (b.pongTimer) {
        clearTimeout(b.pongTimer);
        b.pongTimer = null;
      }
      if (!closed) {
        reportStatus();
        scheduleReconnect(b);
      }
    };
  };

  const scheduleReconnect = (b) => {
    if (closed || b.reconnectTimer) return;
    const wait = b.backoffMs;
    b.backoffMs = Math.min(8000, Math.round(b.backoffMs * 1.5));
    b.reconnectTimer = setTimeout(() => {
      b.reconnectTimer = null;
      connectBroker(b);
    }, wait);
  };

  onStatus('Connecting to live relay...');
  for (const b of brokerStates) {
    connectBroker(b);
  }
  publishEnvelope({ kind: 'join' });

  await Promise.race([
    firstReadyPromise,
    new Promise((resolve) => setTimeout(() => resolve(false), 4500)),
  ]);

  const activeNames = getConnectedNames();
  const initialLabel =
    activeNames.length > 0 ? `Live via ${activeNames.join(' + ')}` : 'Connecting to relay...';
  if (activeNames.length === 0) {
    errCbs.forEach((cb) =>
      cb(new Error('Relays are taking longer than usual — still retrying in the background...'))
    );
  }

  // Heartbeat + stale-peer cleanup
  const heartbeatTimer = setInterval(() => {
    if (closed) return;
    publishEnvelope({ kind: 'hb' });
    const now = Date.now();
    for (const [pid, ts] of peerLastSeen.entries()) {
      if (now - ts > 40000) {
        dropPeer(pid);
      }
    }
  }, 10000);

  // Mobile OS wake-up handler: probe or reconnect sockets AND re-subscribe so all retained messages arrive immediately!
  let hiddenAt = 0;
  const onVisibilityChange = () => {
    if (typeof document === 'undefined' || closed) return;
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      return;
    }
    if (document.visibilityState === 'visible') {
      const sleptMs = hiddenAt ? Date.now() - hiddenAt : 0;
      for (const b of brokerStates) {
        if (!b.ready || !b.ws || b.ws.readyState !== 1) {
          b.backoffMs = 1500;
          connectBroker(b);
        } else if (sleptMs > 1200) {
          // Re-subscribe on open sockets (forces broker to deliver any new retained messages!)
          // and send PINGREQ to verify socket didn't silently die while phone OS froze the tab.
          try {
            b.ws.send(encodeSubscribe(2, subFilter));
            b.ws.send(PINGREQ_PACKET);
            if (b.pongTimer) clearTimeout(b.pongTimer);
            b.pongTimer = setTimeout(() => {
              if (!closed && b.ws) {
                try {
                  b.ws.close();
                } catch {
                  // ignore
                }
              }
            }, 2500);
          } catch {
            try {
              b.ws.close();
            } catch {
              // ignore
            }
          }
        }
      }
      publishEnvelope({ kind: 'join' });
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  const onPageHide = () => {
    if (!closed) {
      publishEnvelope({ kind: 'bye' });
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onPageHide);
  }

  return {
    selfPeerId,
    get transportLabel() {
      const names = getConnectedNames();
      return names.length > 0 ? `Live via ${names.join(' + ')}` : initialLabel;
    },
    onPeerJoin(cb) {
      joinCbs.add(cb);
      for (const pid of peerLastSeen.keys()) {
        setTimeout(() => cb(pid), 0);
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
      // Flush any early messages that arrived while transport was still initializing!
      if (earlyMsgQueue.length > 0) {
        const queued = earlyMsgQueue.splice(0);
        setTimeout(() => {
          for (const item of queued) {
            cb(item.data, item.fromPeerId);
          }
        }, 0);
      }
      return () => msgCbs.delete(cb);
    },
    async send(data, targetPeerId = null) {
      await publishEnvelope({ kind: 'msg', to: targetPeerId, data });
    },
    async publishRetained(slotKey, data) {
      if (data === null) {
        await publishEnvelope({ kind: 'clear-slot', retainSlot: slotKey, data: null });
      } else {
        await publishEnvelope({ kind: 'msg', to: null, data, retainSlot: slotKey });
      }
    },
    async leave() {
      if (closed) return;
      await publishEnvelope({ kind: 'bye' });
      closed = true;
      clearInterval(heartbeatTimer);

      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', onPageHide);
      }

      if (bc) {
        try {
          bc.close();
        } catch {
          // ignore
        }
        bc = null;
      }

      for (const b of brokerStates) {
        if (b.reconnectTimer) clearTimeout(b.reconnectTimer);
        if (b.pingTimer) clearInterval(b.pingTimer);
        if (b.pongTimer) clearTimeout(b.pongTimer);
        if (b.ws) {
          try {
            if (b.ws.readyState === 1) b.ws.send(DISCONNECT_PACKET);
            b.ws.close();
          } catch {
            // ignore
          }
          b.ws = null;
        }
      }
    },
  };
}
