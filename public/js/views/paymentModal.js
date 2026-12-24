import { api, esc, fmtInr } from '../api.js';

/**
 * Open the pass.io Demo Payment Gateway modal.
 * Supports UPI, Card, NetBanking (always authorized) and Wallet, then calls onAuthorized({ paymentMethod, paymentRef }).
 */
export function openDemoPaymentModal({ title, subtitle, seats = [], amount, walletBalance = 0, onAuthorized, onCancel }, ctx) {
  const modalRoot = document.getElementById('modal-root');
  let selectedMethod = 'upi';

  const close = () => {
    modalRoot.innerHTML = '';
    if (onCancel) onCancel();
  };

  const draw = () => {
    const methodDetails =
      selectedMethod === 'upi'
        ? `<label class="field" style="margin-bottom:14px;">
             <span>UPI ID (Demo — always succeeds)</span>
             <input class="input" value="customer@okpassio" />
           </label>`
        : selectedMethod === 'card'
        ? `<div class="form-grid" style="margin-bottom:14px;">
             <label class="field full"><span>Card Number (Demo)</span><input class="input" value="4242 •••• •••• 4242" /></label>
             <label class="field"><span>Expiry</span><input class="input" value="12/29" /></label>
             <label class="field"><span>CVV</span><input class="input" value="777" /></label>
           </div>`
        : selectedMethod === 'netbanking'
        ? `<label class="field" style="margin-bottom:14px;">
             <span>Select Bank (Demo)</span>
             <select class="select"><option>HDFC Demo Bank</option><option>ICICI Demo Bank</option><option>SBI Demo Bank</option></select>
           </label>`
        : `<div class="notice ${walletBalance >= amount ? 'success' : 'warn'}" style="margin-bottom:14px;">
             Wallet Balance: <strong>${fmtInr(walletBalance)}</strong>
             ${walletBalance < amount ? ' — insufficient balance; choose UPI/Card/NetBanking for instant demo approval.' : ' — ready for instant deduction.'}
           </div>`;

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="pay-backdrop">
        <div class="modal" style="max-width:480px;" role="dialog" aria-modal="true">
          <div class="modal-header">
            <div>
              <span class="badge badge-active">pass.io DemoPay · 256-bit Test Gateway</span>
              <h2 style="margin:8px 0 4px;">Complete Payment</h2>
              <div style="font-size:13px;color:var(--text-muted);">${esc(title)} · ${esc(subtitle)}</div>
            </div>
            <button class="close-btn" id="close-pay">×</button>
          </div>

          <div class="queue-stats" style="grid-template-columns:1fr 1fr;margin-bottom:16px;">
            <div class="stat-mini">
              <small>${seats.length ? 'Selected Seats' : 'Order'}</small>
              <strong style="font-size:15px;">${seats.length ? esc(seats.join(', ')) : 'Pass Checkout'}</strong>
            </div>
            <div class="stat-mini">
              <small>Amount Payable</small>
              <strong>${fmtInr(amount)}</strong>
            </div>
          </div>

          <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">Select Payment Option</div>
          <div class="pay-method-grid">
            <button type="button" class="pay-method-card ${selectedMethod === 'upi' ? 'active' : ''}" data-pay-method="upi">
              <strong>UPI Instant</strong>
              <small>GPay · PhonePe · Demo Success</small>
            </button>
            <button type="button" class="pay-method-card ${selectedMethod === 'card' ? 'active' : ''}" data-pay-method="card">
              <strong>Credit / Debit Card</strong>
              <small>Visa · Mastercard · Demo Success</small>
            </button>
            <button type="button" class="pay-method-card ${selectedMethod === 'netbanking' ? 'active' : ''}" data-pay-method="netbanking">
              <strong>NetBanking</strong>
              <small>All Major Banks · Demo Success</small>
            </button>
            <button type="button" class="pay-method-card ${selectedMethod === 'wallet' ? 'active' : ''}" data-pay-method="wallet">
              <strong>pass.io Wallet</strong>
              <small>Bal: ${fmtInr(walletBalance)}</small>
            </button>
          </div>

          ${methodDetails}

          <div id="pay-status"></div>

          <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:8px;">
            <button type="button" class="btn btn-secondary" id="btn-pay-cancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="btn-pay-submit">Pay ${fmtInr(amount)} &amp; Confirm</button>
          </div>
        </div>
      </div>
    `;

    modalRoot.querySelector('#close-pay').onclick = close;
    modalRoot.querySelector('#btn-pay-cancel').onclick = close;
    modalRoot.querySelector('#pay-backdrop').onclick = (e) => {
      if (e.target.id === 'pay-backdrop') close();
    };

    modalRoot.querySelectorAll('[data-pay-method]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedMethod = btn.dataset.payMethod;
        draw();
      });
    });

    modalRoot.querySelector('#btn-pay-submit').addEventListener('click', async () => {
      const submitBtn = modalRoot.querySelector('#btn-pay-submit');
      const statusBox = modalRoot.querySelector('#pay-status');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Authorizing...';
      statusBox.innerHTML = `<div class="notice warn" style="margin-bottom:10px;">Contacting pass.io DemoPay Gateway...</div>`;

      try {
        const payRes = await api('/api/payments/demo', {
          method: 'POST',
          body: { method: selectedMethod, amount },
        });
        statusBox.innerHTML = `<div class="notice success" style="margin-bottom:10px;">Payment Authorized (${esc(payRes.paymentRef)}) ✓ Issuing 30s QR pass...</div>`;
        await new Promise((r) => setTimeout(r, 350));
        await onAuthorized({ paymentMethod: selectedMethod, paymentRef: payRes.paymentRef });
        modalRoot.innerHTML = '';
      } catch (err) {
        submitBtn.disabled = false;
        submitBtn.textContent = `Pay ${fmtInr(amount)} & Confirm`;
        statusBox.innerHTML = `<div class="notice error" style="margin-bottom:10px;">${esc(err.message)}</div>`;
        ctx.toast(err.message, 'error');
      }
    });
  };

  draw();
}
