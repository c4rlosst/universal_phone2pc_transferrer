(() => {
  const linkVisual = document.getElementById('linkVisual');
  const entryStep = document.getElementById('entryStep');
  const sendStep = document.getElementById('sendStep');
  const codeInput = document.getElementById('codeInput');
  const statusEl = document.getElementById('status');
  const connectBtn = document.getElementById('connectBtn');
  const pickBtn = document.getElementById('pickBtn');
  const fileInput = document.getElementById('fileInput');
  const uploadList = document.getElementById('uploadList');
  const overallStatus = document.getElementById('overallStatus');
  const debugLine = document.getElementById('debugLine');

  const sig = new SignalingClient();
  let pc = null;
  let dc = null;
  let wsOpened = false;
  let pendingCode = null;
  let connectDeadline = null; // guards both "join never answered" and "webrtc never opened"

  // Visible connection diagnostics — helps pin down exactly where a stuck
  // "Connecting…" is failing (never reached the server vs. reached it but
  // something after that hung) without needing remote devtools on a phone.
  const READY_STATE_NAMES = ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'];
  function updateDebugLine() {
    if (!sig.ws) return;
    const state = READY_STATE_NAMES[sig.ws.readyState] || sig.ws.readyState;
    debugLine.textContent = `ws: ${sig.ws.url} — ${state}`;
  }
  updateDebugLine();
  setInterval(updateDebugLine, 500);

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = 'status-line' + (kind ? ' ' + kind : '');
  }

  function setLinkState(state) {
    linkVisual.setAttribute('data-state', state);
  }

  // Pre-fill from a QR-scanned URL like /phone.html?code=123456
  const params = new URLSearchParams(location.search);
  if (params.get('code')) {
    codeInput.value = params.get('code').replace(/\D/g, '').slice(0, 6);
  }

  codeInput.addEventListener('input', () => {
    codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6);
  });

  codeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') connectBtn.click();
  });

  function resetConnectButton() {
    connectBtn.disabled = false;
    connectBtn.textContent = 'Connect';
    clearTimeout(connectDeadline);
  }

  connectBtn.addEventListener('click', () => {
    const code = codeInput.value.trim();
    if (code.length !== 6) {
      setStatus('Enter the full 6-digit code.', 'error');
      return;
    }
    connectBtn.disabled = true;
    connectBtn.textContent = 'Connecting…';
    setStatus('Connecting…');

    if (wsOpened) {
      sig.join(code);
    } else {
      // The socket to the PC's local server hasn't opened yet — join as
      // soon as it does, but if it never does, that's most likely the
      // phone being unable to reach the PC over the network at all.
      pendingCode = code;
      clearTimeout(connectDeadline);
      connectDeadline = setTimeout(() => {
        if (!wsOpened) {
          setStatus(NETWORK_TROUBLE_HINT, 'error');
          resetConnectButton();
        }
      }, 6000);
    }
  });

  sig.addEventListener('open', () => {
    wsOpened = true;
    if (pendingCode) {
      sig.join(pendingCode);
      pendingCode = null;
    }
  });

  sig.addEventListener('ws-error', () => {
    if (!wsOpened) {
      setStatus(NETWORK_TROUBLE_HINT, 'error');
      resetConnectButton();
    }
  });

  sig.addEventListener('close', () => {
    setStatus(NETWORK_TROUBLE_HINT, 'error');
    setLinkState('waiting');
    entryStep.style.display = 'block';
    sendStep.style.display = 'none';
    resetConnectButton();
  });

  sig.addEventListener('joined', () => {
    setStatus('Paired! Setting up a direct link to your PC…');
    setLinkState('connecting');
    clearTimeout(connectDeadline);
    connectDeadline = setTimeout(() => {
      if (!dc || dc.readyState !== 'open') {
        setStatus(DIRECT_LINK_TROUBLE_HINT, 'error');
      }
    }, 12000);
  });

  sig.addEventListener('error', (ev) => {
    setStatus(ev.detail.message || 'Something went wrong.', 'error');
    resetConnectButton();
  });

  sig.addEventListener('signal', async (ev) => {
    const { payload } = ev.detail;
    if (payload.sdp) {
      if (!pc) createPeerConnection();
      await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      sig.signal({ sdp: answer });
    } else if (payload.candidate) {
      if (pc) {
        try {
          await pc.addIceCandidate(payload.candidate);
        } catch (_) {
          /* benign race */
        }
      }
    }
  });

  sig.addEventListener('peer-left', (ev) => {
    setStatus(ev.detail.reason || 'The PC disconnected.', 'error');
    setLinkState('waiting');
    entryStep.style.display = 'block';
    sendStep.style.display = 'none';
    connectBtn.disabled = false;
    connectBtn.textContent = 'Connect';
    if (dc) dc.close();
    if (pc) pc.close();
    dc = null;
    pc = null;
  });

  function createPeerConnection() {
    pc = new RTCPeerConnection(RTC_CONFIG);
    pc.onicecandidate = (ev) => {
      if (ev.candidate) sig.signal({ candidate: ev.candidate });
    };
    pc.oniceconnectionstatechange = () => {
      console.log('[webrtc] ice state:', pc.iceConnectionState);
      if (pc.iceConnectionState === 'failed') {
        setStatus(DIRECT_LINK_TROUBLE_HINT, 'error');
      }
    };
    pc.ondatachannel = (ev) => {
      dc = ev.channel;
      wireDataChannel();
    };
  }

  function wireDataChannel() {
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => {
      clearTimeout(connectDeadline);
      setLinkState('connected');
      entryStep.style.display = 'none';
      sendStep.style.display = 'block';
    };
    dc.onclose = () => setLinkState('waiting');
  }

  pickBtn.addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files || []);
    if (!files.length) return;
    pickBtn.disabled = true;
    overallStatus.className = 'status-line';

    // Large batches skip real image thumbnails — decoding hundreds of
    // full-resolution photos just to show a tiny preview is what actually
    // bogs down (or crashes) a mobile browser tab, not the transfer itself.
    const useThumbnails = files.length <= THUMBNAIL_LIMIT;

    let sentCount = 0;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const id = `f${Date.now()}-${i}`;
      pickBtn.textContent = `Sending ${i + 1} of ${files.length}…`;
      overallStatus.textContent = `Sending ${i + 1} of ${files.length} (${sentCount} sent so far)…`;
      addUploadRow(id, file, useThumbnails);
      try {
        await sendFile(dc, file, id, (sent, total) => updateRow(id, sent, total));
        markRowDone(id);
        sentCount += 1;
      } catch (err) {
        markRowError(id);
      }
    }

    dc.send(JSON.stringify({ type: 'all-done', count: sentCount }));
    overallStatus.textContent = `Sent ${sentCount} of ${files.length} file${files.length === 1 ? '' : 's'}. You can select more, or check your PC.`;
    overallStatus.className = 'status-line good';
    pickBtn.disabled = false;
    pickBtn.textContent = 'Select more';
    fileInput.value = '';
  });

  async function sendFile(channel, file, id, onProgress) {
    channel.send(
      JSON.stringify({
        type: 'file-start',
        id,
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
      })
    );

    let offset = 0;
    while (offset < file.size) {
      if (channel.bufferedAmount > BUFFERED_AMOUNT_HIGH) {
        await waitForBufferedAmountLow(channel);
      }
      const slice = file.slice(offset, offset + CHUNK_SIZE);
      const buf = await slice.arrayBuffer();
      channel.send(buf);
      offset += buf.byteLength;
      onProgress(offset, file.size);
    }

    channel.send(JSON.stringify({ type: 'file-end', id }));
  }

  function waitForBufferedAmountLow(channel) {
    return new Promise((resolve) => {
      channel.bufferedAmountLowThreshold = BUFFERED_AMOUNT_LOW;
      const handler = () => {
        channel.removeEventListener('bufferedamountlow', handler);
        resolve();
      };
      channel.addEventListener('bufferedamountlow', handler);
    });
  }

  function addUploadRow(id, file, useThumbnails) {
    // Keep the DOM light no matter how large the batch is — drop the
    // oldest row before adding a new one, releasing its thumbnail if any.
    while (uploadList.children.length >= MAX_VISIBLE_ITEMS) {
      const oldest = uploadList.firstElementChild;
      const oldImg = oldest.querySelector('img.thumb');
      if (oldImg && oldImg.src.startsWith('blob:')) URL.revokeObjectURL(oldImg.src);
      oldest.remove();
    }

    const row = document.createElement('div');
    row.className = 'upload-row';
    row.id = `row-${id}`;

    const isImage = (file.type || '').startsWith('image/');
    let thumbHtml;
    if (isImage && useThumbnails) {
      const url = URL.createObjectURL(file);
      thumbHtml = `<img class="thumb" src="${url}" alt="" />`;
    } else if (isImage) {
      thumbHtml = `<div class="thumb" style="display:flex;align-items:center;justify-content:center;color:var(--text-faint)">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/></svg>
      </div>`;
    } else {
      thumbHtml = `<div class="thumb" style="display:flex;align-items:center;justify-content:center;color:var(--text-faint)">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="5" width="15" height="14" rx="2"/><path d="M17 9l5-3v12l-5-3"/></svg>
      </div>`;
    }

    row.innerHTML = `
      ${thumbHtml}
      <div class="info">
        <div class="name">${escapeHtml(file.name)}</div>
        <div class="bar-track"><div class="bar-fill" id="bar-${id}"></div></div>
      </div>
      <div class="pct" id="pct-${id}">0%</div>
    `;
    uploadList.appendChild(row);
  }

  function updateRow(id, sent, total) {
    const pct = total ? Math.min(100, Math.round((sent / total) * 100)) : 0;
    const bar = document.getElementById(`bar-${id}`);
    const pctEl = document.getElementById(`pct-${id}`);
    if (bar) bar.style.width = `${pct}%`;
    if (pctEl) pctEl.textContent = `${pct}%`;
  }

  function markRowDone(id) {
    const row = document.getElementById(`row-${id}`);
    if (row) row.classList.add('done');
  }

  function markRowError(id) {
    const pctEl = document.getElementById(`pct-${id}`);
    if (pctEl) {
      pctEl.textContent = '!';
      pctEl.style.color = 'var(--bad)';
    }
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }
})();
