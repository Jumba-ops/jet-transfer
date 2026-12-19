// The screens. Names from other devices are only ever shown as plain text (textContent), never as HTML.
(() => {
const side = document.getElementById('side');
const COLORS = ['#1f5fa8', '#b8432f', '#c58a1c', '#2f7d5b'];
const OPEN = ['asked', 'queued', 'sending'];
const RISKY = 'exe msi msix appx bat cmd com scr pif cpl ps1 vbs vbe js jse wsf hta lnk url reg jar dll iso img docm xlsm pptm apk'.split(' ');
let api, set, screen = 'home', state = null, shown = '', error = '', passwordOn = true, typed = {};

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on')) e[k] = v;
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.filter(k => k !== null && k !== undefined && k !== false));
  return e;
}
const p = (text, cls = 'sub') => el('p', { class: cls }, text);
const button = (text, onclick, cls = '', key = text) => el('button', { class: cls, onclick, 'data-key': key }, text);
const row = (...kids) => el('div', { class: 'row' }, ...kids);
function size(n) {
  if (n < 1000) return n + ' bytes';
  for (const u of ['KB', 'MB', 'GB', 'TB']) { n /= 1000; if (n < 999.5 || u === 'TB') return (n < 10 ? n.toFixed(1) : Math.round(n)) + ' ' + u; }
}
const ending = name => name.includes('.') ? name.split('.').pop().toLowerCase() : '';
const kind = name => ending(name) ? ending(name).toUpperCase() + ' file' : 'Unknown type';
const percent = f => f.size ? Math.floor(100 * f.done / f.size) : 0;
async function call(name, ...args) { const r = await api[name](...args); await tick(); return r; }
function go(to) { screen = to; error = ''; shown = ''; draw(); }
async function home() {
  const busy = state && [...(state.live ? state.live.peers.flatMap(x => x.files) : []), ...(state.joined ? state.joined.files : [])].some(f => f.state === 'sending');
  if (busy && !confirm('A file is still on its way. Stop it?')) return;
  typed = {};
  await api.home();
  screen = 'home'; error = ''; shown = '';
  await tick();
}
// Text boxes keep what you typed when the screen is redrawn
function field(key, props) {
  return el('input', { type: 'text', value: typed[key] || '', autocomplete: 'off', spellcheck: false, 'data-key': key, id: 'f-' + key, ...props,
    oninput: e => { typed[key] = e.target.value; } });
}

// Where received files go
function folderBox() {
  const f = state.folder;
  return el('div', { class: 'item stack' }, el('div', {}, el('div', { class: 'name' }, 'Save files to'), p(f.name)),
    (f.gone || f.problem) && el('p', { class: 'error', role: 'alert' }, f.gone ? "This folder isn't there any more. Choose a folder before you accept files." : f.problem),
    row(button(f.gone ? 'Choose a folder' : 'Change', () => call('pick_folder'), 'small grow', 'folder'), f.chosen && button('Use Downloads', () => call('default_folder'), 'small grow')));
}

// ---------- Screens ----------
function homeScreen() {
  const start = to => async () => { await api.save(typed.name ?? set.name, passwordOn); set = await api.settings(); if (to === 'receive') await api.look(); go(to); };
  if (typed.name === undefined) typed.name = set.name;
  return [el('h1', {}, 'Jet Transfer'), p('Send files to devices on the same Wi-Fi.'),
    el('div', { class: 'stack' }, el('label', { htmlFor: 'f-name' }, 'Your name'), field('name', { maxLength: 40 }), p('Others see this name.')),
    button('Send files', start('send'), 'main big'), button('Receive files', start('receive'), 'big')];
}
function sendScreen() {
  const live = async () => {
    error = await api.go_live(passwordOn ? typed.password || '' : null);
    if (!error) { await api.save(set.name, passwordOn); typed.password = ''; }
    shown = '';
    await tick();
  };
  return [el('h1', {}, 'Send files'),
    el('div', {}, ...state.files.map((f, i) => el('div', { class: 'line row' },
      el('div', { class: 'grow' }, el('div', { class: 'name' }, f.name), p(size(f.size))),
      button('Remove', () => call('remove_file', i), 'small', 'remove' + i)))),
    button(state.files.length ? 'Add more files' : 'Choose files', () => call('pick_files')),
    el('label', { class: 'switch' }, el('input', { type: 'checkbox', role: 'switch', checked: passwordOn, 'data-key': 'switch', onchange: e => { passwordOn = e.target.checked; error = ''; shown = ''; draw(); } }), 'Password'),
    passwordOn ? el('div', { class: 'stack' }, el('label', { htmlFor: 'f-password' }, 'Choose a password'),
      field('password', { type: typed.show ? 'text' : 'password', maxLength: 200, onkeydown: e => { if (e.key === 'Enter') live(); } }),
      row(p(`At least ${set.min_password} characters. It is never saved.`, 'sub grow'), button(typed.show ? 'Hide' : 'Show', () => { typed.show = !typed.show; shown = ''; draw(); }, 'small')))
      : p('No password. Compare the 6-digit number before you tap Allow.'),
    error && el('p', { class: 'error', role: 'alert' }, error),
    button('Go live', live, 'main'), button('Back', home)];
}
const SENDER_SAYS = { asked: 'Waiting for an answer', queued: 'Accepted, next in line', saved: 'Saved', declined: 'Declined', stopped: 'Stopped by the receiver', failed: "Couldn't be sent", lost: 'Connection lost' };
function liveScreen() {
  const s = state.live, out = [el('h1', {}, 'You are live')];
  if (!s.peers.length) out.push(p('On the other device: open Jet Transfer, choose Receive files, then pick "' + s.name + '".'));
  for (const x of s.peers.filter(x => x.state === 'ask')) out.push(el('div', { class: 'item stack' },
    el('div', { class: 'name' }, x.name + ' wants to join'), el('div', { class: 'number' }, x.number),
    p('Allow only if their screen shows the same number.'),
    row(button('Allow', () => call('allow', x.id), 'main grow', 'allow' + x.id), button('Block', () => call('block', x.id), 'grow', 'block' + x.id))));
  s.peers.filter(x => x.state !== 'ask').forEach((x, i) => out.push(el('div', { class: 'item' },
    el('div', { class: 'row' }, i < 4 && el('span', { class: 'dot', style: 'background:' + COLORS[i] }), el('div', { class: 'name grow' }, x.name), x.state === 'gone' && p('Left')),
    ...x.files.map(f => {
      const info = s.files.find(y => y.id === f.id), k = x.id + f.id;
      return el('div', { class: 'line' }, el('div', { class: 'name' }, info.name), el('p', { class: 'sub', id: 'say' + k }, f.state === 'sending' ? '' : SENDER_SAYS[f.state]),
        f.state === 'sending' && el('progress', { id: 'bar' + k, max: 100, value: 0, 'aria-label': 'Progress' }));
    }))));
  out.push(button('Add files', () => call('pick_files')), button('Stop and go back', home),
    el('div', { class: 'stack' }, p('Password: ' + (s.password ? 'on' : 'off')), p("Not in the other device's list? There, type this address: " + s.address)));
  return out;
}
const WHY = { blocked: 'The sender blocked this device.', ended: 'The sender stopped sharing.', lost: 'The connection was lost. Check the Wi-Fi and join again.', refused: 'The sender refused the connection.',
  unreachable: "Couldn't reach that device. Check that both are on the same Wi-Fi and the sender is live.", fake: "That device doesn't know the password. It isn't the sender, so nothing was received." };
function receiveScreen() {
  const byAddress = async () => { error = await api.join_address(typed.address || ''); shown = ''; await tick(); };
  return [el('h1', {}, 'Receive files'), state.found.length ? p('Pick the sender:') : p('Looking for senders on your Wi-Fi. The other device must be live.'),
    ...state.found.map(s => button(s.name + (s.password ? ' (password)' : ''), () => call('join', s.id), 'main', s.id)),
    el('div', { class: 'stack' }, el('label', { htmlFor: 'f-address' }, "Not in the list? Type the sender's address"),
      row(field('address', { maxLength: 30, onkeydown: e => { if (e.key === 'Enter') byAddress(); } }), button('Join', byAddress))),
    error && el('p', { class: 'error', role: 'alert' }, error), folderBox(), button('Back', home)];
}
const RECEIVER_SAYS = { queued: 'Next in line', saved: 'Saved', declined: 'Declined', stopped: 'Stopped', failed: "Couldn't be received. Check free space, or ask the sender to try again.", lost: 'Connection lost' };
function joinedScreen() {
  const r = state.joined, out = [];
  if (r.state === 'connecting') out.push(el('h1', {}, 'Connecting'));
  else if (r.state === 'password' || r.state === 'checking') {
    const send = () => { const t = typed.join || ''; typed.join = ''; call('password', t); };
    out.push(el('h1', {}, r.sender + ' asks for a password'));
    if (r.state === 'checking') out.push(p('Checking'));
    else out.push(r.left !== null && el('p', { class: 'error', role: 'alert' }, `Wrong password. ${r.left} ${r.left === 1 ? 'try' : 'tries'} left.`),
      el('div', { class: 'stack' }, el('label', { htmlFor: 'f-join' }, 'Password'), field('join', { type: 'password', maxLength: 200, onkeydown: e => { if (e.key === 'Enter') send(); } })), button('Join', send, 'main'));
  } else if (r.state === 'waiting') out.push(el('h1', {}, 'Waiting for ' + r.sender), el('div', { class: 'number' }, r.number), p('The sender must see the same number. If it is different, leave.'));
  else {
    out.push(el('h1', {}, r.state === 'ended' ? 'Not connected' : r.files.some(f => f.state === 'asked') ? r.sender + ' wants to send you' : 'Connected to ' + r.sender));
    if (r.state === 'ended') out.push(p(WHY[r.reason] || 'You left.'));
    if (r.state === 'joined') out.push(folderBox());
    const asked = r.files.filter(f => f.state === 'asked');
    if (asked.length > 1) out.push(button(`Accept all ${asked.length} files`, () => call('answer', asked.map(f => f.id), true), 'main', 'all'));
    if (r.files.length) out.push(el('div', {}, ...r.files.map(f => el('div', { class: 'line stack' },
      el('div', {}, el('div', { class: 'name' }, f.name), p(kind(f.name) + ', ' + size(f.size)),
        f.state === 'asked' && RISKY.includes(ending(f.name)) && p('This type can run code. Accept it only if you trust the sender.', 'risk'),
        f.state !== 'asked' && el('p', { class: 'sub', id: 'say' + f.id }, f.state === 'sending' ? '' : RECEIVER_SAYS[f.state] + (f.state === 'saved' ? (f.saved_as !== f.name ? ' as ' + f.saved_as : '') + (f.folder !== state.folder.name ? ' in ' + f.folder : '') : '')),
        f.state === 'sending' && el('progress', { id: 'bar' + f.id, max: 100, value: 0, 'aria-label': 'Progress' })),
      f.state === 'asked' ? row(button('Accept', () => call('answer', [f.id], true), 'main small grow', 'yes' + f.id), button('Decline', () => call('answer', [f.id], false), 'small grow', 'no' + f.id))
        : OPEN.includes(f.state) && button('Stop', () => call('cancel', f.id), 'small', 'stop' + f.id)))));
    else if (r.state === 'joined') out.push(p('No files yet.'));
    if (r.files.some(f => f.state === 'saved')) out.push(button('Open folder', () => call('open_folder')));
  }
  out.push(button(r.state === 'ended' ? 'Back to the list' : 'Leave', async () => {
    if (r.files.some(f => f.state === 'sending') && r.state === 'joined' && !confirm('A file is still on its way. Stop it?')) return;
    typed.join = ''; error = ''; await call('leave');
  }));
  return out;
}

// ---------- Drawing ----------
function draw() {
  if (!state) return;
  const live = state.live, joined = state.joined;
  // Redraw only when something other than the progress changed, so buttons never move under the mouse
  const now = JSON.stringify([screen, passwordOn, error, state], (k, v) => k === 'done' ? undefined : v);
  if (now !== shown) {
    shown = now;
    const focus = document.activeElement && document.activeElement.dataset.key, at = side.scrollTop;
    const parts = screen === 'home' ? homeScreen() : screen === 'send' ? (live ? liveScreen() : sendScreen()) : joined ? joinedScreen() : receiveScreen();
    side.replaceChildren(...parts.filter(Boolean));
    side.scrollTop = at;
    const back = focus && [...side.querySelectorAll('[data-key]')].find(e => e.dataset.key === focus);
    if (back) { back.focus(); if (back.type === 'text' || back.type === 'password') back.setSelectionRange(back.value.length, back.value.length); }
  }
  const bar = (k, f) => { const b = document.getElementById('bar' + k), s = document.getElementById('say' + k); if (b) { b.value = percent(f); s.textContent = `${screen === 'send' ? 'Sending' : 'Receiving'} ${percent(f)}%`; } };
  if (live) live.peers.forEach(x => x.files.forEach(f => bar(x.id + f.id, { ...f, size: live.files.find(y => y.id === f.id).size })));
  if (joined) joined.files.forEach(f => bar(f.id, f));
  fly(live, joined);
}

// ---------- Jets ----------
const trips = {};          // per receiver: which files belong to the current flight
function trip(id, files) {
  const t = trips[id] || (trips[id] = { round: 1, from: 0, ended: 0 });
  if (files.length > t.ended && t.ended) { t.from = t.ended; t.round++; t.ended = 0; }
  const now = files.slice(t.from);
  if (!now.length) return null;
  const has = (...s) => now.some(f => s.includes(f.state)), open = has(...OPEN);
  if (!open) t.ended = files.length;
  return { id, round: t.round, phase: open ? (has('queued', 'sending', 'saved') ? 'fast' : 'wait') : has('saved') ? 'done' : has('stopped', 'failed', 'lost') ? 'failed' : 'declined' };
}
let visit = 0, wasJoined = false;
function fly(live, joined) {
  if (!!joined !== wasJoined) { wasJoined = !!joined; if (joined) visit++; }
  const list = live ? live.peers.filter(x => x.state !== 'ask').map(x => trip(x.id, x.files)) : joined ? [trip('me' + visit, joined.files)] : [];
  Jets.sync(list.filter(Boolean));
}

async function tick() { state = await api.state(); draw(); }
// The phone's back button: true means the app dealt with it
window.goBack = () => { if (screen === 'home') return false; home(); return true; };
async function start() {
  // On a phone the app itself answers; on a laptop pywebview does
  api = window.Phone ? new Proxy({}, { get: (_, name) => async (...a) => JSON.parse(Phone.call(name, JSON.stringify(a))) }) : window.pywebview.api;
  set = await api.settings();
  passwordOn = set.password_on;
  state = await api.state();
  screen = state.live || state.files.length ? 'send' : state.joined || state.found.length ? 'receive' : 'home';
  draw();
  for (;;) {
    await new Promise(r => setTimeout(r, 150));
    try { await tick(); } catch (e) { console.error(e); }
  }
}
if (window.Phone || (window.pywebview && window.pywebview.api && window.pywebview.api.state)) start();
else addEventListener('pywebviewready', start);
})();
