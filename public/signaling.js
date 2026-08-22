// Tiny WebSocket signaling helper shared by the PC and phone pages.
// This channel only ever carries small JSON control messages
// (pairing codes, WebRTC offers/answers/ICE candidates) — never file data.

class SignalingClient extends EventTarget {
  constructor() {
    super();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    this.ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws.addEventListener('open', () => this.dispatchEvent(new Event('open')));
    this.ws.addEventListener('close', () => this.dispatchEvent(new Event('close')));
    this.ws.addEventListener('error', () => this.dispatchEvent(new Event('ws-error')));
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch (_) {
        return;
      }
      this.dispatchEvent(new CustomEvent(msg.type, { detail: msg }));
    });
  }

  send(obj) {
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  host() {
    this.send({ type: 'host' });
  }

  join(code) {
    this.send({ type: 'join', code });
  }

  signal(payload) {
    this.send({ type: 'signal', payload });
  }

  transferComplete(count) {
    this.send({ type: 'transfer-complete', count });
  }
}

// Shared WebRTC config. STUN only (no TURN): fine for same-network use,
// which is this tool's target today. No server here ever relays media.
const RTC_CONFIG = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

// Data channel chunking. 64 KiB is well within what modern browsers (including
// iOS Safari) handle reliably over a data channel, and cuts the per-byte
// message overhead by 4x versus a smaller chunk — noticeable once you're
// sending hundreds of files. Backpressure still guards against blowing up
// memory on big videos.
const CHUNK_SIZE = 64 * 1024;
const BUFFERED_AMOUNT_HIGH = 4 * 1024 * 1024; // pause sending above this
const BUFFERED_AMOUNT_LOW = 1 * 1024 * 1024; // resume sending below this

// Once a batch is this large, skip generating real image/video thumbnails
// (decoding thousands of full-resolution photos for on-screen previews is
// what actually crashes a mobile browser tab, not the transfer itself).
const THUMBNAIL_LIMIT = 30;

// Cap how many rows/tiles stay in the DOM at once, regardless of batch size.
// Older completed entries are dropped from view (but never from the
// underlying data — the PC's zip-all still includes everything received).
const MAX_VISIBLE_ITEMS = 40;

const NETWORK_TROUBLE_HINT =
  "Your phone can't reach this PC over the network. Check that: (1) both devices are on the same WiFi — not a guest network, (2) on the PC, Windows Firewall allows Node.js on Private networks, and the WiFi is set to \"Private\" (not \"Public\") in Windows network settings.";

const DIRECT_LINK_TROUBLE_HINT =
  "Paired, but couldn't open a direct connection to the other device. This usually means the WiFi network keeps devices isolated from each other (a \"guest network\" or router \"AP isolation\" setting) — try the main WiFi network on both devices.";

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
