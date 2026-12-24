import { api, esc, fmtDate, fmtInr } from '../api.js';

export async function renderGateView(root, state, ctx) {
  const { user, events } = state;
  if (!user || (user.role !== 'host' && user.role !== 'admin')) {
    root.innerHTML = `
      <div class="empty-state">
        <h2>Gate Scanner</h2>
        <p>Sign in as a <strong>Host</strong> or <strong>Admin</strong> to scan and validate tickets.</p>
        <button class="btn btn-primary" id="gate-signin-btn">Sign In</button>
      </div>
    `;
    root.querySelector('#gate-signin-btn')?.addEventListener('click', () => ctx.openAuth());
    return;
  }

  const hostEvents = events.filter(e => user.role === 'admin' || e.host_id === user.id);
  if (hostEvents.length === 0) {
    root.innerHTML = `
      <div class="empty-state">
        <h2>Gate Scanner</h2>
        <p>You have no events to scan tickets for.</p>
        <a href="#host" class="btn btn-primary">Create an Event</a>
      </div>
    `;
    return;
  }

  let selectedEventId = hostEvents[0].id;
  let scanning = false;
  let videoStream = null;
  let animationFrame = null;
  let lastScanTime = 0;
  const SCAN_COOLDOWN = 2000;

  let draw = () => {
    const event = hostEvents.find(e => e.id === selectedEventId);
    root.innerHTML = `
      <div class="section-header">
        <div>
          <h1>Gate Scanner</h1>
          <div class="section-sub">Scan attendee QR codes to validate and check in tickets for <strong>${esc(event?.title || '')}</strong></div>
        </div>
      </div>

      <div class="two-col">
        <div class="panel">
          <h3>Select Event</h3>
          <div class="form-grid">
            <label class="field full">
              <span>Event</span>
              <select class="select" id="gate-event-select">
                ${hostEvents.map(e => `<option value="${esc(e.id)}" ${e.id === selectedEventId ? 'selected' : ''}>${esc(e.title)} (${esc(e.city)}) · ${esc(fmtDate(e.start_time))}</option>`).join('')}
              </select>
            </label>
          </div>
        </div>

        <div class="panel">
          <h3>Quick Stats</h3>
          <div class="kpi-grid" style="grid-template-columns: repeat(2, 1fr);">
            <div class="kpi-card"><small>Total Passes</small><strong>${event?.totalCapacity ?? 0}</strong></div>
            <div class="kpi-card"><small>Sold</small><strong>${event?.soldCount ?? 0}</strong></div>
            <div class="kpi-card"><small>Checked In</small><strong id="gate-checked-in">0</strong></div>
            <div class="kpi-card"><small>Active</small><strong>${event?.totalAvailable ?? 0}</strong></div>
          </div>
        </div>
      </div>

      <div class="panel" style="margin-top:20px;">
        <h3>Scanner</h3>
        <div id="scanner-container" style="position:relative; max-width:500px; margin:0 auto;">
          <video id="scanner-video" playsinline style="width:100%; border-radius:12px; background:#000; display:none;"></video>
          <canvas id="scanner-canvas" style="position:absolute; top:0; left:0; width:100%; height:100%; border-radius:12px; display:none;"></canvas>
          <div id="scanner-placeholder" style="text-align:center; padding:40px; color:var(--text-muted); background:var(--bg-elev); border-radius:12px; border:1px dashed var(--border);">
            <div style="font-size:48px; margin-bottom:16px;">📷</div>
            <div>Click "Start Scanner" to begin</div>
            <div style="font-size:12px; margin-top:8px;">Grant camera permission when prompted</div>
          </div>
          <div id="scanner-overlay" style="position:absolute; top:0; left:0; width:100%; height:100%; border-radius:12px; border:3px solid var(--emerald); box-shadow:0 0 20px rgba(16,185,129,0.5); pointer-events:none; display:none;">
            <div style="position:absolute; top:-12px; left:50%; transform:translateX(-50%); background:var(--emerald); color:#062118; padding:2px 12px; border-radius:999px; font-size:11px; font-weight:700;">SCAN AREA</div>
          </div>
        </div>
        <div style="display:flex; gap:10px; justify-content:center; margin-top:16px; flex-wrap:wrap;">
          <button class="btn btn-primary" id="btn-start-scan" style="display:inline-flex;">Start Scanner</button>
          <button class="btn btn-secondary" id="btn-stop-scan" style="display:none;">Stop Scanner</button>
          <button class="btn btn-secondary" id="btn-manual-entry" style="display:inline-flex;">Manual Entry</button>
        </div>
        <div id="scanner-status" style="margin-top:12px; text-align:center; min-height:24px;"></div>
      </div>

      <div class="panel" style="margin-top:20px; max-height:400px; overflow-y:auto;">
        <h3>Recent Scans</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>Ticket</th><th>Attendee</th><th>Tier</th><th>Result</th></tr></thead>
            <tbody id="scan-history"></tbody>
          </table>
        </div>
      </div>
    `;

    // Update checked-in count
    updateCheckedInCount(event?.id);

    root.querySelector('#gate-event-select').addEventListener('change', (e) => {
      selectedEventId = e.target.value;
      draw();
    });

    root.querySelector('#btn-start-scan').addEventListener('click', startScanner);
    root.querySelector('#btn-stop-scan').addEventListener('click', stopScanner);
    root.querySelector('#btn-manual-entry').addEventListener('click', openManualEntry);
  };

  async function updateCheckedInCount(eventId) {
    try {
      const res = await api(`/api/events/${eventId}`);
      const checkedIn = res.event.tiers.reduce((sum, t) => sum + (t.total_qty - t.available_qty), 0);
      // This is approximate; better would be a dedicated API
      const el = root.querySelector('#gate-checked-in');
      if (el) {
        // We'll fetch actual checked-in count from host dashboard stats
        const dashRes = await api('/api/host/dashboard');
        const eventStats = dashRes.events.find(e => e.id === eventId);
        if (eventStats) el.textContent = eventStats.queueSummary?.waitingQueue ?? '—';
      }
    } catch {}
  }

  async function startScanner() {
    const video = root.querySelector('#scanner-video');
    const canvas = root.querySelector('#scanner-canvas');
    const placeholder = root.querySelector('#scanner-placeholder');
    const overlay = root.querySelector('#scanner-overlay');
    const statusEl = root.querySelector('#scanner-status');

    try {
      videoStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      video.srcObject = videoStream;
      video.style.display = 'block';
      canvas.style.display = 'block';
      overlay.style.display = 'block';
      placeholder.style.display = 'none';
      root.querySelector('#btn-start-scan').style.display = 'none';
      root.querySelector('#btn-stop-scan').style.display = 'inline-flex';
      statusEl.innerHTML = '<span style="color:var(--emerald);">📷 Scanner active — point camera at QR code</span>';
      scanning = true;
      await video.play();
      scanFrame(video, canvas);
    } catch (err) {
      statusEl.innerHTML = `<span class="notice error">Camera access denied: ${esc(err.message)}</span>`;
      console.error(err);
    }
  }

  function stopScanner() {
    scanning = false;
    if (videoStream) {
      videoStream.getTracks().forEach(t => t.stop());
      videoStream = null;
    }
    if (animationFrame) cancelAnimationFrame(animationFrame);
    const video = root.querySelector('#scanner-video');
    const canvas = root.querySelector('#scanner-canvas');
    const placeholder = root.querySelector('#scanner-placeholder');
    const overlay = root.querySelector('#scanner-overlay');
    video.style.display = 'none';
    canvas.style.display = 'none';
    overlay.style.display = 'none';
    placeholder.style.display = 'block';
    root.querySelector('#btn-start-scan').style.display = 'inline-flex';
    root.querySelector('#btn-stop-scan').style.display = 'none';
    root.querySelector('#scanner-status').innerHTML = '<span style="color:var(--text-muted);">Scanner stopped</span>';
  }

  function scanFrame(video, canvas) {
    if (!scanning) return;
    const ctx2d = canvas.getContext('2d', { willReadFrequently: true });
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    ctx2d.drawImage(video, 0, 0, canvas.width, canvas.height);
    const imageData = ctx2d.getImageData(0, 0, canvas.width, canvas.height);
    const code = jsQR(imageData.data, canvas.width, canvas.height, { inversionAttempts: 'attemptBoth' });
    if (code && code.data) {
      const now = Date.now();
      if (now - lastScanTime > SCAN_COOLDOWN) {
        lastScanTime = now;
        processScannedCode(code.data);
      }
    }
    animationFrame = requestAnimationFrame(() => scanFrame(video, canvas));
  }

  async function processScannedCode(payload) {
    const statusEl = root.querySelector('#scanner-status');
    statusEl.innerHTML = '<span style="color:var(--gold);">⏳ Verifying...</span>';
    try {
      const res = await api('/api/gate/verify', {
        method: 'POST',
        body: { payload: payload.trim(), checkIn: true }
      });
      addToHistory(res);
      if (res.result.valid) {
        if (res.checkedInNow) {
          statusEl.innerHTML = `<span class="notice success">✅ Checked in: ${esc(res.ticketInfo.ownerName)} — ${esc(res.ticketInfo.tierName)}</span>`;
          playSuccessSound();
        } else if (res.ticketInfo?.status === 'CHECKED_IN') {
          statusEl.innerHTML = `<span class="notice warn">⚠️ Already checked in: ${esc(res.ticketInfo.ownerName)}</span>`;
          playWarningSound();
        } else {
          statusEl.innerHTML = `<span class="notice warn">⚠️ Valid QR but not checked in (status: ${esc(res.ticketInfo?.status)}). Scan again to check in.</span>`;
          playWarningSound();
        }
      } else {
        statusEl.innerHTML = `<span class="notice error">❌ Invalid: ${esc(res.result.code)} — ${esc(res.result.reason || '')}</span>`;
        playErrorSound();
      }
      updateCheckedInCount(selectedEventId);
    } catch (err) {
      statusEl.innerHTML = `<span class="notice error">❌ Error: ${esc(err.message)}</span>`;
      playErrorSound();
    }
  }

  function addToHistory(res) {
    const tbody = root.querySelector('#scan-history');
    const row = document.createElement('tr');
    const time = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const valid = res.result.valid;
    const info = res.ticketInfo;
    row.innerHTML = `
      <td>${time}</td>
      <td><code style="font-family:var(--mono);font-size:11px;">${esc(info?.id || '—')}</code></td>
      <td>${esc(info?.ownerName || '—')}</td>
      <td>${esc(info?.tierName || '—')}</td>
      <td>
        <span class="badge ${valid ? 'badge-active' : 'badge-danger'}">
          ${valid ? (res.checkedInNow ? '✅ Checked In' : info?.status === 'CHECKED_IN' ? '✅ Already In' : '✅ Valid') : `❌ ${esc(res.result.code)}`}
        </span>
      </td>
    `;
    tbody.prepend(row);
    // Keep only last 50
    while (tbody.children.length > 50) tbody.lastChild.remove();
  }

  function openManualEntry() {
    const payload = prompt('Paste QR payload (format: DT1:ticketId:slot:signature):');
    if (payload) processScannedCode(payload);
  }

  function playSuccessSound() { beep(800, 150); }
  function playWarningSound() { beep(500, 300); }
  function playErrorSound() { beep(300, 500); }
  function beep(freq, dur) {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain).connect(ctx.destination);
      osc.frequency.value = freq;
      osc.type = 'sine';
      gain.gain.setValueAtTime(0.1, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur / 1000);
      osc.start();
      osc.stop(ctx.currentTime + dur / 1000);
    } catch {}
  }

  // Cleanup on route change
  const originalDraw = draw;
  draw = () => {
    stopScanner();
    originalDraw();
  };

  originalDraw();
}