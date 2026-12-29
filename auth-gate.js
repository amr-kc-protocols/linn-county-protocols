/*
 * Crew security question. Load it first in <head> on every page:
 *   <script src="auth-gate.js"></script>
 *
 * It asks for the last name of the Kansas City and Linn County Medical
 * Director. Capitals, a title ("Dr.", "MD") and a first name don't matter.
 * Only a one-way hash (PBKDF2-SHA256) of the answer is stored here.
 *
 * This keeps casual visitors out. It is not real security: the answer is
 * public, and so are the files, which anyone can open directly on GitHub.
 *
 * Once a device unlocks, it stays unlocked (localStorage). Both sites share
 * the amr-kc-protocols.github.io origin, so unlocking one unlocks the other.
 * Devices that unlocked with the earlier username and password stay unlocked.
 *
 * To change the answer, compute a new hash (lowercase, letters only) and
 * replace HASH below:
 *   node -e 'console.log(require("crypto").pbkdf2Sync("lastname",
 *     "amr-kc-protocols/crew-gate/v2",310000,32,"sha256").toString("hex"))'
 * Copy the same file to linn-county-protocols. To make every device answer
 * again, also change KEY (for example, amr_crew_unlock_2).
 */
(function () {
  var HASH = '73d7d677a0ed9bb5b1f7632429b8ccae9967cbd7f3b4f51ea93ba647a5d5406e';
  var SALT = 'amr-kc-protocols/crew-gate/v2';
  var ITER = 310000;
  var KEY = 'amr_crew_unlock';

  // Local test servers and files opened from disk skip the screen.
  var h = location.hostname;
  if (!h || h === 'localhost' || h === '127.0.0.1') return;

  function stored() {
    try { if (localStorage.getItem(KEY)) return true; } catch (e) {}
    try { if (sessionStorage.getItem(KEY)) return true; } catch (e) {}
    return false;
  }
  if (stored()) return;

  var root = document.documentElement;
  root.classList.add('amr-locked');

  var css =
    'html.amr-locked body{visibility:hidden!important;overflow:hidden!important}' +
    '#amr-gate{--g-bg:#f4f5f7;--g-card:#fff;--g-ink:#14181f;--g-mute:#5b6472;--g-line:#d5d9e0;' +
    '--g-accent:#b3122e;--g-err:#b3122e;' +
    'position:fixed;inset:0;z-index:2147483647;visibility:visible;background:var(--g-bg);color:var(--g-ink);' +
    'display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto;' +
    'font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
    '@media (prefers-color-scheme:dark){#amr-gate{--g-bg:#0f1217;--g-card:#181c23;--g-ink:#eef1f5;' +
    '--g-mute:#a3acb9;--g-line:#2f3642;--g-accent:#ff5a6e;' +
    '--g-err:#ff7a8a}}' +
    '#amr-gate *{box-sizing:border-box}' +
    '#amr-gate .g-card{width:100%;max-width:380px;background:var(--g-card);border:1px solid var(--g-line);' +
    'border-radius:14px;padding:24px 20px;box-shadow:0 6px 24px rgba(0,0,0,.08)}' +
    '#amr-gate h1{margin:0 0 4px;font-size:20px;line-height:1.25}' +
    '#amr-gate .g-sub{margin:0 0 16px;color:var(--g-mute);font-size:14px}' +
    '#amr-gate label{display:block;margin:0 0 10px;font-size:16px;font-weight:600}' +
    '#amr-gate input{display:block;width:100%;margin:0 0 14px;padding:12px;font:inherit;font-size:16px;' +
    'color:var(--g-ink);background:var(--g-card);border:1px solid var(--g-line);border-radius:8px}' +
    '#amr-gate input:focus{outline:2px solid var(--g-accent);outline-offset:1px}' +
    '#amr-gate button{width:100%;padding:12px;font:inherit;font-weight:700;color:#fff;' +
    'background:var(--g-accent);border:0;border-radius:8px;cursor:pointer}' +
    '#amr-gate button[disabled]{opacity:.6;cursor:wait}' +
    '#amr-gate .g-err{min-height:20px;margin:10px 0 0;color:var(--g-err);font-size:14px}';

  var style = document.createElement('style');
  style.textContent = css;
  (document.head || root).appendChild(style);

  function hex(buf) {
    var b = new Uint8Array(buf), s = '';
    for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    return s;
  }

  // "Dr. First Last, MD" and "LAST " both come down to the last name
  function lastName(text) {
    var words = text.toLowerCase().replace(/[.'\u2019]/g, '').split(/[^a-z]+/).filter(function (w) {
      return w && !/^(dr|doctor|md|do)$/.test(w);
    });
    return words.length ? words[words.length - 1] : '';
  }

  function derive(answer) {
    var enc = new TextEncoder();
    return crypto.subtle.importKey('raw', enc.encode(answer), 'PBKDF2', false, ['deriveBits'])
      .then(function (k) {
        return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(SALT), iterations: ITER }, k, 256);
      })
      .then(hex);
  }

  function remember() {
    try { localStorage.setItem(KEY, HASH); return; } catch (e) {}
    try { sessionStorage.setItem(KEY, HASH); } catch (e) {}
  }

  function build() {
    if (document.getElementById('amr-gate')) return;
    var gate = document.createElement('div');
    gate.id = 'amr-gate';
    gate.setAttribute('role', 'dialog');
    gate.setAttribute('aria-modal', 'true');
    gate.setAttribute('aria-labelledby', 'amr-gate-title');
    gate.innerHTML =
      '<form class="g-card" novalidate>' +
        '<h1 id="amr-gate-title">Security question</h1>' +
        '<p class="g-sub">For AMR employees only.</p>' +
        '<label for="amr-gate-answer">What is the last name of the Kansas City and Linn County Medical Director?</label>' +
        '<input id="amr-gate-answer" name="answer" type="text" autocomplete="off" autocapitalize="words" ' +
          'autocorrect="off" spellcheck="false" aria-describedby="amr-gate-err" required>' +
        '<button type="submit">Continue</button>' +
        '<p class="g-err" id="amr-gate-err" role="alert" aria-live="assertive"></p>' +
      '</form>';
    document.body.appendChild(gate);

    var form = gate.querySelector('form');
    var input = gate.querySelector('#amr-gate-answer');
    var btn = gate.querySelector('button');
    var err = gate.querySelector('.g-err');

    if (!(window.crypto && crypto.subtle && window.TextEncoder)) {
      err.textContent = 'This browser cannot check the answer. Update it, or open the site in Safari or Chrome.';
      btn.disabled = true;
      return;
    }

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var answer = lastName(input.value);
      if (!answer) { err.textContent = 'Enter the last name.'; input.focus(); return; }
      btn.disabled = true;
      btn.textContent = 'Checking…';
      err.textContent = '';
      derive(answer).then(function (got) {
        if (got === HASH) {
          remember();
          gate.remove();
          style.remove();
          root.classList.remove('amr-locked');
        } else {
          err.textContent = 'That is not right. Check the spelling and try again.';
          input.focus();
          input.select();
        }
      }, function () {
        err.textContent = 'Could not check the answer. Try again.';
      }).then(function () {
        btn.disabled = false;
        btn.textContent = 'Continue';
      });
    });

    input.focus();
  }

  if (document.body) build();
  else document.addEventListener('DOMContentLoaded', build);
})();
