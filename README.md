# Universal Phone2PC Transferrer

Pair your phone and your PC with a short code, then send photos and videos
straight from one to the other. Nothing is ever uploaded to, or stored on,
a server — files travel directly between the two browsers over a WebRTC
connection, and everything disappears the moment you close the tab.

## How it works

1. Open the site's URL on your PC — it shows a 6-digit code and a QR code.
2. On your phone, scan the QR code or type the code into the phone page.
3. The two devices negotiate a direct peer-to-peer connection. Once
   connected, pick photos or videos on your phone and they stream straight
   to your PC.
4. Download files individually from your PC, or grab everything at once
   as a zip.

The server's only job is introductions: it hands out the pairing code and
relays the small handshake messages needed to open a direct connection
between the two browsers. It never sees, touches, or stores a single photo
or video — that's true even while a transfer is in progress, since files
flow browser-to-browser, not through the server.

## Deployment

This app is meant to be **deployed once to a free host that keeps a Node
process running** (not a serverless platform like Vercel — this needs a
persistent WebSocket connection, which serverless functions don't support).
[Render](https://render.com)'s free tier works well:

1. Sign up at render.com (free) and connect your GitHub account.
2. **New +** → **Web Service** → select this repo.
3. Build command: `npm install`. Start command: `npm start`. Instance type:
   **Free**.
4. Deploy. Render gives you a permanent URL like
   `https://your-app-name.onrender.com`.

That's it — no further configuration needed. The app automatically uses
whatever domain it's running on for the QR code and pairing link, so once
it's deployed, just open that URL on your PC and phone from now on. No more
running anything locally, no firewall or router configuration, no LAN IP
guessing.

One caveat: Render's free tier "spins down" the server after 15 minutes of
no traffic, so the very first connection after a period of inactivity can
take 20–50 seconds while it wakes back up. After that it responds instantly
until it goes idle again.

### Running locally (development only)

```bash
npm install
npm start
```

This starts the app on `http://localhost:3000`, which is fine for testing
in a single browser but generally won't work for pairing an actual phone —
phones can't reliably reach a PC's local network address (this is exactly
the kind of local-network flakiness that deploying to a real host avoids).

## Notes

- The app only uses a STUN server for WebRTC connection setup (no data
  relayed through it), with no TURN fallback. If both devices are behind
  very restrictive NATs with no direct path between them, the connection
  may fail to establish — this covers the vast majority of home/mobile
  networks, but not every network configuration.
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
