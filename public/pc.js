(() => {
  const linkVisual = document.getElementById('linkVisual');
  const codeDisplay = document.getElementById('codeDisplay');
  const statusEl = document.getElementById('status');
  const qrBox = document.getElementById('qrBox');
  const qrImg = document.getElementById('qrImg');
  const manualUrl = document.getElementById('manualUrl');
  const galleryCard = document.getElementById('galleryCard');
  const galleryGrid = document.getElementById('galleryGrid');
  const emptyNote = document.getElementById('emptyNote');
  const zipBtn = document.getElementById('zipBtn');

  const sig = new SignalingClient();
  let pc = null;
  let dc = null;
  let myCode = null;

  // id -> { name, mimeType, size, received, chunks: [], tileEl, progressEl }
  const incoming = new Map();
  // id -> Blob, kept only in memory for zip-all / re-download
  const completedBlobs = new Map();

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = 'status-line' + (kind ? ' ' + kind : '');
  }

  function setLinkState(state) {
    linkVisual.setAttribute('data-state', state);
  }

  function showCode(code) {
    const digits = code.split('');
    [...codeDisplay.children].forEach((el, i) => {
      el.textContent = digits[i] || '·';
    });
  }

  async function setupQr(code) {
    try {
      const ipRes = await fetch('/api/local-ip').then((r) => r.json());
      const host = ipRes.ips && ipRes.ips[0] ? `${ipRes.ips[0]}:${ipRes.port}` : location.host;
      const phoneUrl = `http://${host}/phone.html?code=${code}`;
      manualUrl.textContent = phoneUrl;

      const qrRes = await fetch(`/api/qr?text=${encodeURIComponent(phoneUrl)}`).then((r) => r.json());
      if (qrRes.dataUrl) {
        qrImg.src = qrRes.dataUrl;
        qrBox.style.display = 'flex';
      }
    } catch (err) {
      manualUrl.textContent = `Enter this code at ${location.host}/phone.html`;
    }
  }

  sig.addEventListener('open', () => sig.host());

  sig.addEventListener('code', (ev) => {
    myCode = ev.detail.code;
    showCode(myCode);
    setStatus('Share this code with your phone, or scan the QR below.');
    setupQr(myCode);
  });

  sig.addEventListener('error', (ev) => {
    setStatus(ev.detail.message || 'Something went wrong.', 'error');
  });

  let connectDeadline = null;

  sig.addEventListener('peer-joined', () => {
    setStatus('Phone connected — setting up a direct link…');
    setLinkState('connecting');
    startWebRTC();
    clearTimeout(connectDeadline);
    connectDeadline = setTimeout(() => {
      if (!dc || dc.readyState !== 'open') {
        setStatus(DIRECT_LINK_TROUBLE_HINT, 'error');
      }
    }, 12000);
  });

  sig.addEventListener('signal', async (ev) => {
    const { payload } = ev.detail;
    if (!pc) return;
    if (payload.sdp) {
      await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
    } else if (payload.candidate) {
      try {
        await pc.addIceCandidate(payload.candidate);
      } catch (_) {
        /* ignore benign race on rapid ICE candidates */
      }
    }
  });

  sig.addEventListener('peer-left', (ev) => {
    setStatus(ev.detail.reason || 'Phone disconnected.', 'error');
    setLinkState('waiting');
    if (dc) dc.close();
    if (pc) pc.close();
    dc = null;
    pc = null;
  });

  sig.addEventListener('ws-error', () => {
    setStatus(NETWORK_TROUBLE_HINT, 'error');
  });

  sig.addEventListener('close', () => {
    setStatus('Lost connection to the local server. Refresh to start over.', 'error');
  });

  async function startWebRTC() {
    pc = new RTCPeerConnection(RTC_CONFIG);
    dc = pc.createDataChannel('transfer', { ordered: true });
    wireDataChannel();

    pc.onicecandidate = (ev) => {
      if (ev.candidate) sig.signal({ candidate: ev.candidate });
    };
    pc.oniceconnectionstatechange = () => {
      console.log('[webrtc] ice state:', pc.iceConnectionState);
      if (pc.iceConnectionState === 'failed') {
        setStatus(DIRECT_LINK_TROUBLE_HINT, 'error');
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    sig.signal({ sdp: offer });
  }

  function wireDataChannel() {
    dc.binaryType = 'arraybuffer';

    dc.onopen = () => {
      clearTimeout(connectDeadline);
      setStatus('Connected. Waiting for photos & videos from your phone…', 'good');
      setLinkState('connected');
      galleryCard.style.display = 'block';
    };

    dc.onclose = () => {
      setLinkState('waiting');
    };

    dc.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        handleControlMessage(JSON.parse(ev.data));
      } else {
        handleChunk(ev.data);
      }
    };
  }

  let activeId = null;

  function handleControlMessage(msg) {
    if (msg.type === 'file-start') {
      activeId = msg.id;
      const entry = {
        name: msg.name,
        mimeType: msg.mimeType,
        size: msg.size,
        received: 0,
        chunks: [],
      };
      incoming.set(msg.id, entry);
      renderPlaceholderTile(msg.id, entry);
      emptyNote.style.display = 'none';
    } else if (msg.type === 'file-end') {
      finishFile(msg.id);
      activeId = null;
    } else if (msg.type === 'all-done') {
      setStatus(`All done — received ${completedBlobs.size} file${completedBlobs.size === 1 ? '' : 's'}. You can disconnect any time.`, 'good');
      setLinkState('done');
      if (completedBlobs.size > 1) zipBtn.style.display = 'inline-flex';
    }
  }

  function handleChunk(buf) {
    if (activeId == null) return;
    const entry = incoming.get(activeId);
    if (!entry) return;
    entry.chunks.push(buf);
    entry.received += buf.byteLength;
    updateProgressTile(activeId, entry);
  }

  function renderPlaceholderTile(id, entry) {
    const tile = document.createElement('div');
    tile.className = 'media-tile';
    tile.id = `tile-${id}`;
    tile.innerHTML = `
      <div class="tile-progress">0%</div>
      <div class="tile-label">${escapeHtml(entry.name)}</div>
    `;
    galleryGrid.prepend(tile);
  }

  function updateProgressTile(id, entry) {
    const tile = document.getElementById(`tile-${id}`);
    if (!tile) return;
    const pctEl = tile.querySelector('.tile-progress');
    if (pctEl && entry.size) {
      const pct = Math.min(100, Math.round((entry.received / entry.size) * 100));
      pctEl.textContent = `${pct}%`;
    }
  }

  function finishFile(id) {
    const entry = incoming.get(id);
    if (!entry) return;
    const blob = new Blob(entry.chunks, { type: entry.mimeType || 'application/octet-stream' });
    entry.chunks = null; // release the array refs; the Blob holds the data now
    completedBlobs.set(id, { blob, name: entry.name });
    const url = URL.createObjectURL(blob);

    const tile = document.getElementById(`tile-${id}`);
    if (!tile) return;
    const isVideo = (entry.mimeType || '').startsWith('video/');
    const mediaTag = isVideo
      ? `<video src="${url}" controls playsinline preload="metadata"></video>`
      : `<img src="${url}" alt="${escapeHtml(entry.name)}" loading="lazy" />`;

    tile.innerHTML = `
      ${mediaTag}
      <div class="tile-label">${escapeHtml(entry.name)}</div>
      <a class="dl-badge" href="${url}" download="${escapeHtml(entry.name)}" title="Download">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0-4-4m4 4 4-4M4 20h16"/></svg>
      </a>
    `;

    if (completedBlobs.size > 1) zipBtn.style.display = 'inline-flex';
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  zipBtn.addEventListener('click', async () => {
    zipBtn.disabled = true;
    zipBtn.textContent = 'Zipping…';
    try {
      const zip = new JSZip();
      const usedNames = new Set();
      for (const { blob, name } of completedBlobs.values()) {
        let finalName = name;
        let n = 1;
        while (usedNames.has(finalName)) {
          const dot = name.lastIndexOf('.');
          finalName = dot === -1 ? `${name} (${n})` : `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
          n += 1;
        }
        usedNames.add(finalName);
        zip.file(finalName, blob);
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'transfer.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } finally {
      zipBtn.disabled = false;
      zipBtn.textContent = 'Download all (.zip)';
    }
  });
})();
