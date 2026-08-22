# Universal Phone2PC Transferrer

Pair your phone and your PC with a short code, then send photos and videos
straight from one to the other. Nothing is ever uploaded to, or stored on,
a server — files travel directly between the two browsers over a WebRTC
connection, and everything disappears the moment you close the tab.

## How it works

1. Run the app on your PC. It starts a tiny local server on your network.
2. Open the PC page in a browser — it shows a 6-digit code and a QR code.
3. On your phone (same WiFi network), scan the QR code or type the code
   into the phone page.
4. The two devices negotiate a direct peer-to-peer connection. Once
   connected, pick photos or videos on your phone and they stream straight
   to your PC.
5. Download files individually from your PC, or grab everything at once
   as a zip.

The server's only job is introductions: it hands out the pairing code and
relays the small handshake messages needed to open a direct connection
between the two browsers. It never sees, touches, or stores a single photo
or video — that's true even while a transfer is in progress, since files
flow browser-to-browser, not through the server.

## Requirements

- [Node.js](https://nodejs.org) 18 or newer
- Your phone and PC connected to the **same WiFi network**

## Setup

```bash
npm install
npm start
```

The terminal will print two links, e.g.:

```
On this PC:      http://localhost:3000
On your network: http://192.168.1.23:3000
```

Open the "On this PC" link in a browser on your computer — that's your
receiving screen. Your phone reaches the app through the "On your network"
address, which is exactly what the QR code on that page encodes.

## Notes

- This is built for local-network use today: the app only uses a STUN
  server for connection setup (no data relayed through it), with no TURN
  fallback. If your router isolates devices from each other (common on
  some public/guest WiFi), the direct connection may fail to establish —
  try a home network instead.
- Large videos are sent in small chunks with built-in backpressure, so
  the phone won't run out of memory even on a long transfer.
- Refreshing or closing either page ends the session immediately — there
  is nothing left behind to clean up.

## Project structure

```
server.js            Express + WebSocket signaling server (pairing codes only)
public/
  index.html          Landing page — choose PC or phone
  pc.html / pc.js      PC pairing screen + received-media gallery
  phone.html / phone.js Phone code entry + file picker + sender
  signaling.js         Shared WebSocket signaling client + WebRTC config
  style.css            Shared styling
  lib/jszip.min.js     Vendored JSZip, used for the "download all" zip
```
