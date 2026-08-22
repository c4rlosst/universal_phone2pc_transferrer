// Universal Phone2PC Transferrer — signaling server
//
// This server NEVER sees file contents. It only relays small WebRTC
// signaling messages (SDP offers/answers, ICE candidates) between a
// "pc" client and a "phone" client that share a short pairing code.
// Once the two browsers establish a direct WebRTC connection, photos
// and videos flow straight from phone to PC over that connection —
// nothing is ever written to disk or kept in server memory beyond the
// tiny in-flight signaling messages.

const express = require('express');
const http = require('http');
const os = require('os');
const path = require('path');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const CODE_TTL_MS = 10 * 60 * 1000; // pairing code expires if unused
const SESSION_TTL_MS = 60 * 60 * 1000; // hard safety cap on a paired session

const app = express();
app.use((req, res, next) => {
  console.log(`[http] ${req.method} ${req.url} from ${req.socket.remoteAddress}`);
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

// --- Local network IP helper (so the PC page can show a URL/QR the phone can reach) ---
function getLocalIPs() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

app.get('/api/local-ip', (req, res) => {
  res.json({ ips: getLocalIPs(), port: PORT });
});

app.get('/api/qr', async (req, res) => {
  const text = req.query.text;
  if (!text) return res.status(400).json({ error: 'Missing text' });
  try {
    const dataUrl = await QRCode.toDataURL(text, { margin: 1, width: 280 });
    res.json({ dataUrl });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate QR code' });
  }
});

const server = http.createServer(app);
server.on('upgrade', (req) => {
  console.log(`[ws] upgrade request for ${req.url} from ${req.socket.remoteAddress}`);
});
const wss = new WebSocketServer({ server, path: '/ws' });

// In-memory only. Nothing here ever touches disk, and it is discarded
// the moment a room closes or the process restarts.
const rooms = new Map(); // code -> { pc: ws|null, phone: ws|null, timer, createdAt }

function generateCode() {
  let code;
  do {
    code = String(Math.floor(100000 + Math.random() * 900000));
  } while (rooms.has(code));
  return code;
}

function closeRoom(code, reason) {
  const room = rooms.get(code);
  if (!room) return;
  clearTimeout(room.timer);
  for (const role of ['pc', 'phone']) {
    const ws = room[role];
    if (ws && ws.readyState === ws.OPEN) {
      safeSend(ws, { type: 'peer-left', reason: reason || 'Session ended' });
    }
  }
  rooms.delete(code);
}

function safeSend(ws, msg) {
  try {
    ws.send(JSON.stringify(msg));
  } catch (_) {
    // socket already gone; nothing to clean up beyond normal close handling
  }
}

wss.on('connection', (ws, req) => {
  ws.role = null;
  ws.code = null;
  console.log(`[ws] connected from ${req.socket.remoteAddress}`);

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (_) {
      return;
    }
    console.log(`[ws] message: ${msg.type}${msg.code ? ' code=' + msg.code : ''}`);

    switch (msg.type) {
      case 'host': {
        const code = generateCode();
        const timer = setTimeout(() => {
          const room = rooms.get(code);
          if (room && !room.phone) closeRoom(code, 'Code expired');
        }, CODE_TTL_MS);
        rooms.set(code, { pc: ws, phone: null, timer, createdAt: Date.now() });
        ws.role = 'pc';
        ws.code = code;
        safeSend(ws, { type: 'code', code });
        break;
      }

      case 'join': {
        const room = rooms.get(msg.code);
        if (!room || !room.pc) {
          safeSend(ws, { type: 'error', message: 'That code is invalid or has expired.' });
          return;
        }
        if (room.phone) {
          safeSend(ws, { type: 'error', message: 'That code is already in use.' });
          return;
        }
        clearTimeout(room.timer);
        room.phone = ws;
        ws.role = 'phone';
        ws.code = msg.code;
        // Hard cap so a forgotten open tab can't linger forever.
        room.timer = setTimeout(() => closeRoom(msg.code, 'Session timed out'), SESSION_TTL_MS);

        safeSend(ws, { type: 'joined' });
        safeSend(room.pc, { type: 'peer-joined' });
        break;
      }

      case 'signal': {
        // Opaque relay: forward SDP/ICE payloads to the other peer in the room.
        const room = rooms.get(ws.code);
        if (!room) return;
        const other = ws.role === 'pc' ? room.phone : room.pc;
        if (other) safeSend(other, { type: 'signal', payload: msg.payload });
        break;
      }

      case 'transfer-complete': {
        // Informational only, used so the PC UI can show a friendly summary.
        const room = rooms.get(ws.code);
        if (!room) return;
        const other = ws.role === 'pc' ? room.phone : room.pc;
        if (other) safeSend(other, { type: 'transfer-complete', count: msg.count });
        break;
      }

      default:
        break;
    }
  });

  ws.on('close', (code, reason) => {
    console.log(`[ws] closed (role=${ws.role || 'unassigned'}) code=${code} reason=${reason || ''}`);
    if (ws.code) closeRoom(ws.code, ws.role === 'pc' ? 'PC disconnected' : 'Phone disconnected');
  });

  ws.on('error', (err) => {
    console.log(`[ws] error: ${err.message}`);
  });
});

wss.on('error', (err) => {
  console.log(`[ws] server error: ${err.message}`);
});

server.listen(PORT, () => {
  const ips = getLocalIPs();
  console.log('\nUniversal Phone2PC Transferrer is running.\n');
  console.log(`  On this PC:      http://localhost:${PORT}`);
  if (ips.length) {
    ips.forEach((ip) => console.log(`  On your network: http://${ip}:${PORT}`));
  } else {
    console.log('  Could not detect a LAN IP — make sure this PC is on WiFi/Ethernet.');
  }
  console.log('\nOpen the PC link above on your computer, then scan the QR code with your phone.\n');
});
