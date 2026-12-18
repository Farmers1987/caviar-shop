// Admin: shop orders from private customers (Stripe), with DPD and Dirva pickup status. Loaded by admin.html.
(function () {
  var pw = '', orders = null, filter = 'todo', openId = null, test = false, role = 'admin';
  var $ = function (id) { return document.getElementById(id); };
  var DPD_PHONE = '8 700 55 700'; // DPD Lietuva, courier pickups and help for contract customers
  var C = { line: '#274536', soft: '#D5DACF', muted: '#B3BDB0', accent: '#8FD3A8', warn: '#f6e7b0', bad: '#F3B6A8', done: '#B8E6C8' };
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') e.textContent = v;
      else if (k === 'style') e.setAttribute('style', v);
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function money(c) { var s = (Math.round(c) / 100).toFixed(2).split('.'); return s[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + s[1] + ' €'; }
  function freshText(date) {
    var d = new Date(date + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    return 'Ready for DPD Fresh pickup ' + d + ': packed, label on, in the fridge.';
  }
  function pickupText(date, win) {
    var d = new Date(date + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    return 'DPD courier collects ' + d + (win ? ', ' + win.replace('-', '–') : '') + '.';
  }
  function when(t) { return t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''; }
  function btn(text, onclick, ghost) { return el('button', { type: 'button', style: 'padding:9px 13px;font:inherit;cursor:pointer;border:1px solid ' + C.accent + ';background:' + (ghost ? 'none' : C.accent) + ';color:' + (ghost ? C.accent : '#0E2219') + ';font-weight:600', text: text, onclick: onclick }); }
  function call(action, body) {
    return fetch('/api/admin-stock?action=' + action, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Admin-Password': pw }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var er = new Error(d.error || 'failed'); er.told = !!d.told; throw er; } return d; }); });
  }

  // One status per order, in the words the team uses.
  function status(o) {
    if (o.refunded && o.refunded >= o.total) return ['Refunded', C.bad, false];
    if (o.delivery === 'pickup') {
      if (o.collected) return ['Collected', C.soft, false];
      if (o.inDirva) return ['Waiting in Dirva', C.done, true];
      return ['Bring to Dirva', C.warn, true];
    }
    var s = o.dpdStatus && o.dpdStatus.text || '';
    if (/deliver/i.test(s) && !/out for|not/i.test(s)) return ['Delivered', C.soft, false];
    if (o.shipped || (o.dpdStatus && o.dpdStatus.at)) return ['With DPD', C.done, false];
    if (o.parcel) return ['Label ready: pack and hand to DPD', C.warn, true];
    return ['Create DPD shipment', C.bad, true];
  }
  var FILTERS = [['todo', 'To do'], ['pickup', 'Pickup in Dirva'], ['dpd', 'DPD'], ['all', 'All'], ['refunded', 'Refunded']];
  function match(o) {
    if (filter === 'todo') return status(o)[2];
    if (filter === 'pickup') return o.delivery === 'pickup';
    if (filter === 'dpd') return o.delivery === 'dpd';
    if (filter === 'refunded') return o.refunded > 0;
    return true;
  }

  function render() {
    var box = $('tab-shop'); box.textContent = '';
    box.appendChild(el('h1', { text: role === 'admin' ? 'Shop orders' : 'Dirva orders' }));
    box.appendChild(el('p', { class: 'hint', text: (test ? 'Test mode: these are sandbox orders. ' : '') + (role === 'admin' ? 'Private customers\' orders (newest first, up to 90 days back). Payments and refunds are handled in Stripe; mark pickups and hand-overs here.' : 'Orders to pack for DPD and orders customers collect here. Mark each step when it is done. The customer shows the order number when collecting.') }));
    if (role === 'admin') {
      var smsNote = el('span', { class: 'hint', style: 'margin-left:10px' });
      box.appendChild(el('p', { style: 'margin:0 0 14px' }, [btn('Send test SMS to Dirva', function () {
        var b = this; b.disabled = true; smsNote.textContent = 'Sending…';
        call('sms_test', {}).then(function (r) { smsNote.textContent = 'Sent to ' + r.sent.map(function (x) { return x.to; }).join(', ') + '. Ask Dirva if it arrived.'; b.disabled = false; },
          function (e) { smsNote.textContent = e.message === 'sms_not_configured' ? 'SMS is not set up yet (Twilio keys or Dirva number missing in Vercel).' : 'The SMS could not be sent. See the logs.'; b.disabled = false; });
      }, true), smsNote]));
    }
    var todo = orders.filter(function (o) { return status(o)[2]; }).length;
    var week = orders.filter(function (o) { return Date.now() - o.created < 7 * 86400000 && !(o.refunded >= o.total); });
    box.appendChild(el('div', { style: 'display:flex;gap:10px;flex-wrap:wrap;margin:0 0 16px' }, role === 'admin' ? [
      tile('To do', String(todo)), tile('Orders, last 7 days', String(week.length)), tile('Revenue, last 7 days', money(week.reduce(function (a, o) { return a + o.total - (o.refunded || 0); }, 0)))
    ] : [tile('To do', String(todo))]));
    box.appendChild(el('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px' }, FILTERS.map(function (f) {
      var keep = filter; filter = f[0]; var n = orders.filter(match).length; filter = keep;
      var on = filter === f[0];
      return el('button', { type: 'button', 'aria-pressed': String(on), style: 'padding:8px 12px;font:inherit;cursor:pointer;border:1px solid ' + (on ? C.accent : '#4C6A59') + ';background:' + (on ? C.accent : 'none') + ';color:' + (on ? '#0E2219' : 'inherit') + ';font-weight:' + (on ? 600 : 400), text: f[1] + ' · ' + n, onclick: function () { filter = f[0]; render(); } });
    })));
    var list = orders.filter(match);
    if (!list.length) { box.appendChild(el('p', { class: 'hint', text: filter === 'todo' ? 'Nothing to do right now.' : 'No orders here.' })); return; }
    list.forEach(function (o) {
      var open = openId === o.id, st = status(o);
      var head = el('button', { type: 'button', 'aria-expanded': String(open), style: 'width:100%;display:grid;grid-template-columns:96px minmax(0,1fr) 110px 90px auto;gap:12px;align-items:center;padding:12px 14px;background:' + (open ? '#173325' : 'none') + ';border:0;color:inherit;font:inherit;text-align:left;cursor:pointer', onclick: function () { openId = open ? null : o.id; render(); } }, [
        el('strong', { text: o.ref }),
        el('span', { text: o.name + ' · ' + (o.delivery === 'pickup' ? 'Pickup in Dirva' : 'DPD') }),
        el('span', { style: 'color:' + C.soft, text: when(o.created) }),
        el('span', { style: 'text-align:right', text: money(o.total) }),
        el('span', { style: 'display:inline-block;padding:2px 8px;font-size:12px;font-weight:600;color:#0E2219;background:' + st[1] + ';white-space:nowrap;justify-self:end', text: st[0] })
      ]);
      var wrap = el('div', { style: 'border:1px solid ' + C.line + ';margin-bottom:8px;overflow-x:auto' }, [head]);
      if (open) wrap.appendChild(detail(o));
      box.appendChild(wrap);
    });
  }
  function tile(label, value) { return el('div', { style: 'border:1px solid ' + C.line + ';padding:10px 14px;min-width:150px' }, [el('div', { style: 'font-size:12px;color:' + C.muted, text: label }), el('div', { style: 'font-size:22px;font-weight:600', text: value })]); }

  function detail(o) {
    var d = el('div', { style: 'padding:6px 14px 16px;display:flex;flex-direction:column;gap:12px;border-top:1px solid ' + C.line });
    var msgs = el('div');
    d.appendChild(el('p', { style: 'margin:8px 0 0;color:' + C.soft }, [
      o.name + ' · ', el('a', { href: 'mailto:' + o.email, text: o.email }), o.phone ? ' · ' + o.phone : '', o.lang === 'lt' ? ' · ordered in Lithuanian' : '', el('br'),
      o.delivery === 'pickup' ? 'Pickup in Dirva, Dominikonų g. 11' : 'DPD to ' + o.address,
      o.note ? el('br') : null, o.note ? el('strong', { text: 'Note for the courier: ' + o.note }) : null
    ]));
    d.appendChild(el('div', { style: 'display:flex;flex-direction:column;gap:4px' }, o.items.map(function (i) { return el('div', { style: 'color:' + C.soft, text: i.name.replace(/^Antonius Caviar /, '') + ' × ' + i.qty }); }).concat([
      el('div', { style: 'border-top:1px solid ' + C.line + ';padding-top:6px;margin-top:4px', text: 'Total ' + money(o.total) + ' incl. VAT' + (o.shipping ? ' (shipping ' + money(o.shipping) + ')' : '') + (o.refunded ? ' · refunded ' + money(o.refunded) : '') })
    ])));
    var acts = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' });
    if (o.delivery === 'pickup') {
      d.appendChild(el('p', { style: 'margin:0;font-size:14px' }, [o.inDirva ? 'In the Dirva fridge since ' + when(Date.parse(o.inDirva)) + '. ' : 'Not in Dirva yet. ', o.collected ? 'Collected ' + when(Date.parse(o.collected)) + '.' : 'The customer brings the order number ' + o.ref + '.']));
      if (!o.collected) acts.appendChild(o.inDirva ? btn('Undo: not in Dirva', function () { mark(o, 'in_dirva', true, msgs); }, true) : btn('In the Dirva fridge', function () { mark(o, 'in_dirva', false, msgs); }));
      acts.appendChild(o.collected ? btn('Undo: not collected', function () { mark(o, 'collected', true, msgs); }, true) : btn('Collected by customer', function () { mark(o, 'collected', false, msgs); }, !o.inDirva));
    } else {
      if (o.parcel) {
        d.appendChild(el('p', { style: 'margin:0;font-size:14px' }, ['DPD parcel ', el('strong', { text: o.parcel }), ' · ', el('a', { href: o.track, target: '_blank', rel: 'noopener', text: 'Track' }),
          o.dpdStatus ? ' · DPD: ' + o.dpdStatus.text + (o.dpdStatus.at ? ' (' + o.dpdStatus.at + ')' : '') : '',
          el('br'), el('strong', { text: o.pickupDate && o.pickupWindow === 'fresh' ? freshText(o.pickupDate) : o.pickupDate ? pickupText(o.pickupDate, o.pickupWindow) : 'DPD Fresh pickup: arranged by Steffen. Keep it in the fridge until the courier comes.' })]));
        acts.appendChild(btn('Download label (PDF)', function () { label(o, msgs); }, true));
        acts.appendChild(o.shipped ? btn('Undo: not handed over', function () { mark(o, 'handed_over', true, msgs); }, true) : btn('Handed to DPD', function () { mark(o, 'handed_over', false, msgs); }));
      } else {
        d.appendChild(el('p', { style: 'margin:0;font-size:14px;color:' + C.bad, text: 'No DPD shipment was created for this order. Create it in the DPD portal (esiunta.dpd.lt) with the address above.' }));
      }
    }
    acts.appendChild(btn('Report a problem', function () { problem(o, msgs); }, true));
    if (o.pi) acts.appendChild(el('a', { href: 'https://dashboard.stripe.com/' + (o.live ? '' : 'test/') + 'payments/' + o.pi, target: '_blank', rel: 'noopener', style: 'margin-left:auto;font-size:13px', text: 'Open in Stripe (refunds)' }));
    d.appendChild(acts);
    if (!o.mails) d.appendChild(el('p', { style: 'margin:0;font-size:13px;color:' + C.bad, text: 'The order mails have not gone out yet (Stripe will retry).' }));
    d.appendChild(msgs);
    return d;
  }
  function say(box, text, bad) { box.textContent = ''; box.appendChild(el('p', { class: 'note', role: bad ? 'alert' : 'status', style: bad ? 'border-color:' + C.bad : null, text: text })); }
  function mark(o, what, undo, msgs) {
    say(msgs, 'Saving…');
    call('order_mark', { id: o.id, mark: what, undo: undo }).then(function () { return load(pw); }, function () { say(msgs, 'Something went wrong. Please try again.', true); });
  }
  function label(o, msgs) {
    say(msgs, 'Fetching the label from DPD…');
    call('order_label', { id: o.id }).then(function (r) {
      if (!r.label) { say(msgs, 'DPD returned no label. Try again in a minute.', true); return; }
      var a = el('a', { href: 'data:application/pdf;base64,' + r.label, download: 'DPD-label-' + o.ref + '.pdf' }); document.body.appendChild(a); a.click(); a.remove();
      say(msgs, 'Label downloaded.');
    }, function (e) { say(msgs, (e.message === 'dpd_gone' ? 'This shipment no longer exists at DPD (it was deleted, e.g. after a test). Create a new one in the DPD portal if the order still has to go out.' : 'Could not get the label from DPD. Try again in a minute.') + ' If it keeps failing, call DPD on ' + DPD_PHONE + (o.parcel ? ' and give parcel number ' + o.parcel : '') + '.' + (e.told ? ' Steffen has been sent a mail about order ' + o.ref + ' for information.' : ''), true); });
  }
  function courier(o, msgs, b) {
    b.disabled = true; say(msgs, 'Booking the DPD courier…');
    call('order_pickup', { id: o.id }).then(function (r) {
      say(msgs, (r.existing ? 'A DPD courier was already booked at Dirva for ' : 'DPD courier booked for ') + r.date + (r.from ? ', ' + r.from + '–' + r.to : '') + '. This parcel goes with it.');
      setTimeout(function () { load(pw); }, 2500);
    }, function () { b.disabled = false; say(msgs, 'DPD did not accept the booking. Book the courier in the DPD portal (esiunta.dpd.lt) or call DPD on ' + DPD_PHONE + ' and give parcel number ' + o.parcel + '.', true); });
  }
  // Short message about an order; goes by mail to Steffen and Dirva with the order number.
  function problem(o, msgs) {
    msgs.textContent = '';
    var ta = el('textarea', { rows: '3', maxlength: '1000', 'aria-label': 'What is the problem with order ' + o.ref + '?', placeholder: 'What happened? E.g. a tin is missing, the customer did not come…', style: 'width:100%;box-sizing:border-box;padding:9px;font:inherit;background:transparent;color:inherit;border:1px solid ' + C.line });
    var out = el('div');
    var send = btn('Send', function () {
      var text = ta.value.trim();
      if (text.length < 3) { say(out, 'Write a few words about the problem first.', true); ta.focus(); return; }
      send.disabled = true; say(out, 'Sending…');
      call('order_problem', { id: o.id, text: text }).then(function () { msgs.textContent = ''; say(msgs, 'Sent. Steffen got a mail about order ' + o.ref + ' (Dirva got a copy).'); },
        function () { send.disabled = false; say(out, 'Could not send. For DPD problems call DPD on ' + DPD_PHONE + '.', true); });
    });
    msgs.appendChild(el('div', { style: 'display:flex;flex-direction:column;gap:8px' }, [el('p', { style: 'margin:0;font-size:14px' }, [el('strong', { text: 'DPD problem (label will not print, courier did not come)? Call DPD directly: ' + DPD_PHONE + (o.parcel ? ', parcel number ' + o.parcel : '') + '.' }), el('br'), 'Anything else about order ' + o.ref + ', or to let Steffen know what happened – write it here. He gets it by mail, but may not answer straight away.']), ta,
      el('div', { style: 'display:flex;gap:8px' }, [send, btn('Cancel', function () { msgs.textContent = ''; }, true)]), out]));
    ta.focus();
  }

  function badge() {
    var n = orders ? orders.filter(function (o) { return status(o)[2]; }).length : 0;
    var b = $('nShop'); if (b) { b.hidden = !n; b.textContent = n; }
  }
  function load(p) {
    pw = p || pw;
    var box = $('tab-shop');
    if (!orders) { box.textContent = ''; box.appendChild(el('p', { class: 'hint', text: 'Loading orders…' })); }
    return call('orders').then(function (d) { orders = d.orders || []; test = !!d.test; role = d.role || 'admin'; badge(); render(); }, function (e) { box.textContent = ''; say(box, 'Could not load the orders. Please try again.', true); throw e; });
  }
  function count(p) { pw = p || pw; call('orders').then(function (d) { orders = d.orders || []; test = !!d.test; role = d.role || 'admin'; badge(); }, function () {}); }
  window.FCShop = { load: load, count: count };
})();
