/**
 * Zero-Dependency Encrypted MQTT-over-WSS Transport for GitHub Pages
 *
 * Why MQTT-over-WSS instead of STUN-only WebRTC:
 * - Standard HTTPS WebSockets (port 8084/8884/8081) traverse 4G/5G cellular NATs,
 *   iOS Safari, Android Chrome, and strict Wi-Fi firewalls where direct WebRTC ICE fails.
 * - Zero external CDN imports — runs 100% natively from GitHub Pages.
 * - Connects across multiple redundant public brokers with message deduplication,
 *   automatic reconnect on mobile wake, AES-256-GCM room encryption, and a local
 *   BroadcastChannel bridge for <5ms same-browser multi-tab play.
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

export function encodeSubscribe(packetId, topic) {
  const pid = new Uint8Array([(packetId >>> 8) & 0xff, packetId & 0xff]);
  const topicBytes = encodeUtf8Prefixed(topic);
  const qos = new Uint8Array([0x00]);
  return buildPacket(0x82, [pid, topicBytes, qos]);
}

export function encodePublish(topic, payloadText) {
  const topicBytes = encodeUtf8Prefixed(topic);
  const payloadBytes = textEncoder.encode(payloadText);
  return buildPacket(0x30, [topicBytes, payloadBytes]);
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

      // Decode variable-length Remaining Length (1..4 bytes)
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
        if (idx > 4) buf = new Uint8Array(0); // Corrupt frame guard
        return;
      }

      const totalLen = idx + remLen;
      if (buf.length < totalLen) return; // Wait for more bytes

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
          if (qos > 0) pos += 2; // Skip 2-byte packet ID if broker sends QoS 1/2
          if (pos <= body.length) {
            const payload = textDecoder.decode(body.subarray(pos));
            onPacket({ type: 'publish', topic, payload });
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
      topic: `ultimatch/v2/r/${roomCode}`,
      encrypt: async (obj) => JSON.stringify({ p: obj }),
      decrypt: async (str) => {
        const parsed = JSON.parse(str);
        return parsed?.p ?? null;
      },
    };
  }

  const secretMaterial = textEncoder.encode(`ultimatch-room-e2e-v2:${roomCode}`);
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
    topic: `ultimatch/v2/r/${topicSuffix}`,
    async encrypt(obj) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const plaintext = textEncoder.encode(JSON.stringify(obj));
      const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
      return JSON.stringify({
        v: 2,
        iv: bytesToBase64(iv),
        ct: bytesToBase64(new Uint8Array(cipherBuf)),
      });
    },
    async decrypt(str) {
      const parsed = JSON.parse(str);
      if (parsed?.v !== 2 || !parsed.iv || !parsed.ct) return null;
      const iv = base64ToBytes(parsed.iv);
      const ct = base64ToBytes(parsed.ct);
      const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
      return JSON.parse(textDecoder.decode(plainBuf));
    },
  };
}

/* ==========================================================================
   Redundant Multi-Broker Encrypted WSS + BroadcastChannel Transport
   ========================================================================== */
export async function createMqttRelayTransport(roomCode, onStatus = () => {}, brokers = DEFAULT_MQTT_BROKERS) {
  const selfPeerId = `p_${Math.random().toString(36).slice(2, 12)}`;
  const cryptoCtx = await deriveRoomCrypto(roomCode);
  const topic = cryptoCtx.topic;

  const joinCbs = new Set();
  const leaveCbs = new Set();
  const msgCbs = new Set();
  const errCbs = new Set();

  const peerLastSeen = new Map(); // peerId -> timestamp
  const seenMsgIds = new Set();
  const seenOrder = [];
  let closed = false;
  let msgSeq = 0;

  // Track active broker sockets
  const brokerStates = brokers.map((b) => ({
    name: b.name,
    url: b.url,
    ws: null,
    ready: false,
    reconnectTimer: null,
    pingTimer: null,
    backoffMs: 1500,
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
    if (seenOrder.length > 600) {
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

  const handleEnvelope = (env) => {
    if (!env || typeof env !== 'object') return;
    if (!env.from || env.from === selfPeerId) return;
    if (env.to && env.to !== selfPeerId) return;
    if (!rememberMsgId(env.id)) return;

    if (env.kind === 'bye') {
      dropPeer(env.from);
      return;
    }

    touchPeer(env.from);

    if (env.kind === 'join') {
      // Reply directly so the newcomer immediately discovers us
      publishEnvelope({ kind: 'here', to: env.from });
      return;
    }

    if (env.kind === 'here' || env.kind === 'hb') {
      return;
    }

    if (env.kind === 'msg') {
      msgCbs.forEach((cb) => cb(env.data, env.from));
    }
  };

  const publishEnvelope = async ({ kind, to = null, data = null }) => {
    if (closed) return;
    const env = {
      id: `${selfPeerId}_${++msgSeq}_${Date.now().toString(36)}`,
      kind,
      from: selfPeerId,
      to,
      data,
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

    // 2. Encrypted publish to all ready WSS brokers
    const readyBrokers = brokerStates.filter((b) => b.ready && b.ws && b.ws.readyState === 1);
    if (readyBrokers.length === 0) return;

    let encryptedText;
    try {
      encryptedText = await cryptoCtx.encrypt(env);
    } catch {
      return;
    }
    const packet = encodePublish(topic, encryptedText);
    for (const b of readyBrokers) {
      try {
        b.ws.send(packet);
      } catch {
        // ignore transient send error
      }
    }
  };

  // Same-browser BroadcastChannel bridge
  if (typeof BroadcastChannel !== 'undefined') {
    bc = new BroadcastChannel(`ultimatch-local-${roomCode}`);
    bc.onmessage = (event) => handleEnvelope(event.data);
  }

  // First-ready promise so caller knows as soon as at least 1 broker is subscribed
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
      if (pkt.type === 'connack') {
        if (pkt.code === 0) {
          try {
            ws.send(encodeSubscribe(1, topic));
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
        // Announce presence on newly ready broker
        publishEnvelope({ kind: 'join' });
      } else if (pkt.type === 'publish' && pkt.topic === topic) {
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
      }, 24000);
    };

    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        decoder(new Uint8Array(event.data));
      } else if (event.data instanceof Blob) {
        event.data.arrayBuffer().then((ab) => decoder(new Uint8Array(ab)));
      }
    };

    ws.onerror = () => {
      // Handled in onclose
    };

    ws.onclose = () => {
      b.ready = false;
      if (b.pingTimer) {
        clearInterval(b.pingTimer);
        b.pingTimer = null;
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

  // Start connecting all redundant brokers in parallel
  onStatus('Connecting to live relay...');
  for (const b of brokerStates) {
    connectBroker(b);
  }

  // Announce on local BroadcastChannel immediately too
  publishEnvelope({ kind: 'join' });

  // Wait up to 4.5s for the fastest broker to connect (typically ~200ms)
  await Promise.race([
    firstReadyPromise,
    new Promise((resolve) => setTimeout(() => resolve(false), 4500)),
  ]);

  const activeNames = getConnectedNames();
  const transportLabel =
    activeNames.length > 0 ? `Live relay (${activeNames.join(' + ')})` : 'Connecting to relay...';
  if (activeNames.length === 0) {
    errCbs.forEach((cb) =>
      cb(new Error('Relays are taking longer than usual — still retrying in the background...'))
    );
  }

  // Keep presence warm and detect stale peers cleanly
  const heartbeatTimer = setInterval(() => {
    if (closed) return;
    publishEnvelope({ kind: 'hb' });
    const now = Date.now();
    for (const [pid, ts] of peerLastSeen.entries()) {
      if (now - ts > 28000) {
        dropPeer(pid);
      }
    }
  }, 8000);

  // Re-announce immediately when a phone wakes up / tab becomes visible again
  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !closed) {
      for (const b of brokerStates) {
        if (!b.ready && (!b.ws || b.ws.readyState >= 2)) {
          b.backoffMs = 1500;
          connectBroker(b);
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
      return names.length > 0 ? `Live relay (${names.join(' + ')})` : transportLabel;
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
      return () => msgCbs.delete(cb);
    },
    async send(data, targetPeerId = null) {
      await publishEnvelope({ kind: 'msg', to: targetPeerId, data });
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
