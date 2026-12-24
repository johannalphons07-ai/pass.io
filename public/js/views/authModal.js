import { api, esc } from '../api.js';

export function openAuthModal(state, ctx, initialTab = 'login') {
  const modalRoot = document.getElementById('modal-root');
  let mode = initialTab;
  let prefillEmail = '';
  let loginHint = '';

  const close = () => {
    modalRoot.innerHTML = '';
  };

  const customerDemos = (state.personas || []).filter((p) => p.role === 'user');
  const hostDemos = (state.personas || []).filter((p) => p.role === 'host');
  const adminDemo = (state.personas || []).find((p) => p.role === 'admin');

  const draw = () => {
    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="auth-backdrop">
        <div class="modal" style="max-width:500px;" role="dialog" aria-modal="true">
          <div class="modal-header">
            <div>
              <h2 style="margin:0 0 4px;">${mode === 'login' ? 'Sign in to pass.io' : 'Create your pass.io account'}</h2>
              <div style="font-size:13px;color:var(--text-muted);">
                Customer demo switch is instant; Event Host and Admin accounts require password verification.
              </div>
            </div>
            <button class="close-btn" id="close-auth" aria-label="Close">×</button>
          </div>

          <div class="auth-tabs">
            <button type="button" class="auth-tab ${mode === 'login' ? 'active' : ''}" id="tab-login">Sign In</button>
            <button type="button" class="auth-tab ${mode === 'register' ? 'active' : ''}" id="tab-register">Create Account</button>
          </div>

          ${
            mode === 'login'
              ? `${loginHint ? `<div class="notice warn" style="margin-bottom:12px;">${esc(loginHint)}</div>` : ''}
                 <form id="login-form" class="form-grid" style="grid-template-columns:1fr;">
                  <label class="field">
                    <span>Email</span>
                    <input class="input" id="login-email" name="email" type="email" value="${esc(prefillEmail)}" placeholder="aarav@pass.io" required />
                  </label>
                  <label class="field">
                    <span>Password</span>
                    <input class="input" id="login-password" name="password" type="password" placeholder="Enter password" required />
                  </label>
                  <button class="btn btn-primary" type="submit">Sign In</button>
                </form>
                <div class="notice" style="margin-top:12px;font-size:12px;line-height:1.6;">
                  <strong>Demo accounts</strong> — Host: <code>host@pass.io</code> / <code>pass123</code><br />
                  Admin: <code>admin@pass.io</code> / <code>admin123</code>
                </div>`
              : `<form id="register-form" class="form-grid" style="grid-template-columns:1fr;">
                  <label class="field">
                    <span>Full Name</span>
                    <input class="input" name="name" placeholder="Your name or organization" required />
                  </label>
                  <label class="field">
                    <span>Email</span>
                    <input class="input" name="email" type="email" placeholder="you@example.com" required />
                  </label>
                  <label class="field">
                    <span>Password (min 6 chars)</span>
                    <input class="input" name="password" type="password" minlength="6" placeholder="Create a password" required />
                  </label>
                  <label class="field">
                    <span>Account Type</span>
                    <select class="select" name="role">
                      <option value="user">Customer (Book, Queue, Resale)</option>
                      <option value="host">Event Host (Upload Images, Stars, Manage Events)</option>
                    </select>
                  </label>
                  <button class="btn btn-primary" type="submit">Create Account</button>
                </form>`
          }

          <div style="margin-top:18px;padding-top:14px;border-top:1px solid var(--border);">
            <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;">
              Switch Customer Demo Account (1-Click)
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px;">
              ${customerDemos
                .map(
                  (p) =>
                    `<button type="button" class="btn btn-secondary btn-sm" data-customer-switch="${esc(p.id)}">${esc(p.name)}</button>`
                )
                .join('')}
            </div>

            <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px;display:flex;justify-content:space-between;">
              <span>Host &amp; Admin Sign-In (Password Required)</span>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;">
              ${hostDemos
                .map(
                  (h) =>
                    `<button type="button" class="btn btn-secondary btn-sm" data-prefill-email="${esc(h.email)}" data-prefill-label="Event Host (${esc(h.name)})">Host: ${esc(h.name)}</button>`
                )
                .join('')}
              ${
                adminDemo
                  ? `<button type="button" class="btn btn-danger btn-sm" data-prefill-email="${esc(adminDemo.email)}" data-prefill-label="Platform Admin">Sign in as Admin</button>`
                  : ''
              }
            </div>
          </div>
        </div>
      </div>
    `;

    modalRoot.querySelector('#close-auth').onclick = close;
    modalRoot.querySelector('#auth-backdrop').onclick = (e) => {
      if (e.target.id === 'auth-backdrop') close();
    };
    modalRoot.querySelector('#tab-login').onclick = () => {
      mode = 'login';
      draw();
    };
    modalRoot.querySelector('#tab-register').onclick = () => {
      mode = 'register';
      draw();
    };

    modalRoot.querySelector('#login-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: { email: fd.get('email'), password: fd.get('password') },
        });
        close();
        await ctx.onAuthenticated(res.user);
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });

    modalRoot.querySelector('#register-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await api('/api/auth/register', {
          method: 'POST',
          body: {
            name: fd.get('name'),
            email: fd.get('email'),
            password: fd.get('password'),
            role: fd.get('role'),
          },
        });
        close();
        await ctx.onAuthenticated(res.user);
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    });

    modalRoot.querySelectorAll('[data-customer-switch]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await api('/api/auth/switch', {
            method: 'POST',
            body: { userId: btn.dataset.customerSwitch },
          });
          close();
          await ctx.onAuthenticated(res.user);
        } catch (err) {
          ctx.toast(err.message, 'error');
        }
      });
    });

    modalRoot.querySelectorAll('[data-prefill-email]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mode = 'login';
        prefillEmail = btn.dataset.prefillEmail;
        loginHint = `Enter password for ${btn.dataset.prefillLabel} (${prefillEmail})`;
        draw();
        modalRoot.querySelector('#login-password')?.focus();
      });
    });
  };

  draw();
}
