// Orders made by hand and B2B orders from Dirva's shelf: Dirva packs them, records the best-before date of
// the tins (oldest pre-selected) and marks how they left. The admin can also create orders by hand here.
// Loaded by admin.html (tab "Hand orders") and dirva.html. Talks to /api/admin-stock?action=job_*.
(function () {
  var pw = '', jobs = null, shelf = {}, role = 'admin', filter = 'todo', openKey = null, drafts = {};
  var C = { line: '#274536', soft: '#D5DACF', muted: '#B3BDB0', accent: '#8FD3A8', warn: '#f6e7b0', bad: '#F3B6A8', done: '#B8E6C8' };
  var HOW = { pickup: 'Customer collects in Dirva', dpd: 'DPD', bolt: 'Bolt courier' };
  var DPD_PHONE = '8 700 55 700';
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') e.textContent = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function btn(text, onclick, ghost) { return el('button', { type: 'button', style: 'padding:9px 13px;font:inherit;cursor:pointer;border:1px solid ' + C.accent + ';background:' + (ghost ? 'none' : C.accent) + ';color:' + (ghost ? C.accent : '#0E2219') + ';font-weight:600', text: text, onclick: onclick }); }
  function freshText(date) {
    var d = new Date(date + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    return 'Ready for DPD Fresh pickup ' + d + ': packed, label on, in the fridge.';
  }
  function pickupText(date, win) {
    var d = new Date(date + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
    return 'DPD courier collects ' + d + (win ? ', ' + win.replace('-', '–') : '') + '.';
  }
  function when(t) { return t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''; }
  function day(iso) { return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); }
  function money(c) { return (c / 100).toFixed(2).replace('.', ',') + ' €'; }
  function call(action, body) {
    return fetch('/api/admin-stock?action=' + action, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Admin-Password': pw }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) { var er = new Error(d.error || 'failed'); er.data = d; throw er; } return d; }); });
  }
  function say(box, text, bad) { box.textContent = ''; if (text) box.appendChild(el('p', { class: 'note', role: bad ? 'alert' : 'status', style: bad ? 'border-color:' + C.bad : null, text: text })); }
  var input = 'padding:9px 10px;font:inherit;background:transparent;color:inherit;border:1px solid #4C6A59;box-sizing:border-box';

  // What Dirva has to do next.
  function status(j) {
    if (j.status === 'cancelled') return ['Cancelled', C.bad, false];
    if (j.status === 'done') return ['Collected', C.soft, false];
    if (j.status === 'shipped') return [j.delivery === 'bolt' ? 'Sent with Bolt' : 'With DPD', C.done, false];
    if (j.packed) return [j.delivery === 'pickup' ? 'In the fridge: waiting for the customer' : j.delivery === 'bolt' ? 'Packed: book a Bolt courier' : 'Packed: hand to DPD', C.warn, true];
    return ['Pack it', C.warn, true];
  }

  function render() {
    var box = $('tab-jobs'); if (!box) return;
    box.textContent = '';
    box.appendChild(el('h1', { text: role === 'admin' ? 'Hand orders and B2B from Dirva' : 'Other orders: B2B and by phone' }));
    box.appendChild(el('p', { class: 'hint', text: role === 'admin'
      ? 'Orders you make here, and B2B orders sent from Dirva\'s stock. Dirva gets a mail and an SMS for each, packs it, chooses the best-before date of the tins, and marks how it left.'
      : 'Pack each order and choose the best-before date on the tins you take. The oldest date is chosen for you, so the oldest tins go first. Change it if you took tins with another date.' }));
    if (role === 'admin') box.appendChild(createForm());
    var todo = jobs.filter(function (j) { return status(j)[2]; });
    box.appendChild(el('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;margin:16px 0' }, [['todo', 'To do · ' + todo.length], ['all', 'All · ' + jobs.length]].map(function (f) {
      var on = filter === f[0];
      return el('button', { type: 'button', 'aria-pressed': String(on), style: 'padding:8px 12px;font:inherit;cursor:pointer;border:1px solid ' + (on ? C.accent : '#4C6A59') + ';background:' + (on ? C.accent : 'none') + ';color:' + (on ? '#0E2219' : 'inherit') + ';font-weight:' + (on ? 600 : 400), text: f[1], onclick: function () { filter = f[0]; render(); } });
    })));
    var list = filter === 'todo' ? todo : jobs;
    if (!list.length) { box.appendChild(el('p', { class: 'hint', text: filter === 'todo' ? 'Nothing to do right now.' : 'No orders yet.' })); return; }
    list.forEach(function (j) {
      var key = j.kind + j.id, open = openKey === key, st = status(j);
      var head = el('button', { type: 'button', 'aria-expanded': String(open), style: 'width:100%;display:flex;flex-direction:column;gap:4px;padding:12px 14px;background:' + (open ? '#173325' : 'none') + ';border:0;color:inherit;font:inherit;text-align:left;cursor:pointer', onclick: function () { openKey = open ? null : key; render(); } }, [
        el('span', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:10px' }, [
          el('span', {}, [el('strong', { text: j.ref }), ' · ' + j.name]),
          el('span', { style: 'flex:none;padding:2px 8px;font-size:12px;font-weight:600;color:#0E2219;background:' + st[1], text: st[0] })]),
        el('span', { style: 'font-size:14px;color:' + C.soft, text: HOW[j.delivery] + ' · ' + j.items.map(function (i) { return i.qty + ' × ' + i.name; }).join(', ') }),
        el('span', { style: 'font-size:13px;color:' + C.muted, text: when(j.created) })
      ]);
      var wrap = el('div', { style: 'border:1px solid ' + C.line + ';margin-bottom:8px' }, [head]);
      if (open) wrap.appendChild(detail(j));
      box.appendChild(wrap);
    });
  }

  function detail(j) {
    var d = el('div', { style: 'padding:6px 14px 16px;display:flex;flex-direction:column;gap:12px;border-top:1px solid ' + C.line });
    var msgs = el('div');
    d.appendChild(el('p', { style: 'margin:8px 0 0;color:' + C.soft }, [
      j.name, j.phone ? ' · ' + j.phone : '', j.email ? ' · ' + j.email : '', el('br'),
      j.delivery === 'pickup' ? 'Collects in Dirva, Dominikonų g. 11' : (j.delivery === 'bolt' ? 'Bolt courier to ' : 'DPD to ') + j.address,
      j.note ? el('br') : null, j.note ? el('strong', { text: 'Note: ' + j.note }) : null,
      role === 'admin' && (j.total != null || j.payment) ? el('br') : null,
      role === 'admin' && (j.total != null || j.payment) ? [j.total != null ? money(j.total) : '', j.payment].filter(Boolean).join(' · ') : null
    ]));
    if (j.status === 'cancelled') { d.appendChild(el('p', { class: 'hint', text: 'This order was cancelled. Its tins are back in stock.' })); return d; }

    // 1. Packing with best-before dates.
    if (!j.packed) d.appendChild(packForm(j, msgs));
    else {
      var byItem = {}; j.picks.forEach(function (p) { (byItem[p.id] = byItem[p.id] || []).push(p); });
      var fmt = function (list, total) { return !list ? '?' : list.length === 1 && list[0].qty === total ? day(list[0].date) : list.map(function (p) { return p.qty + ' × ' + day(p.date); }).join(', '); };
      d.appendChild(el('div', { style: 'font-size:14px' }, [el('strong', { text: 'Packed ' + when(Date.parse(j.packed)) + '.' }), el('br')].concat(j.items.map(function (i) {
        return el('div', { text: i.qty + ' × ' + i.name + ': best before ' + fmt(byItem[i.id], i.qty) });
      }))));
    }

    // 2. How it leaves Dirva.
    var acts = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' });
    var out = j.status === 'shipped' || j.status === 'done';
    if (j.packed && !out) acts.appendChild(btn('Change the dates', function () { act('job_unpack', j, msgs, ''); }, true));
    if (j.delivery === 'dpd') {
      if (j.parcel || j.shipment) {
        d.appendChild(el('p', { style: 'margin:0;font-size:14px' }, ['DPD parcel ', el('strong', { text: j.parcel || 'label not made yet' }), j.track ? ' · ' : '', j.track ? el('a', { href: j.track, target: '_blank', rel: 'noopener', text: 'Track' }) : null,
          el('br'), el('strong', { text: j.pickupDate && j.pickupWindow === 'fresh' ? freshText(j.pickupDate) : j.pickupDate ? pickupText(j.pickupDate, j.pickupWindow) : 'DPD Fresh pickup: arranged by Steffen. Keep it in the fridge until the courier comes.' })]));
        acts.appendChild(btn('Download label (PDF)', function () { label(j, msgs); }, true));
      } else d.appendChild(el('p', { style: 'margin:0;font-size:14px;color:' + C.bad, text: 'No DPD shipment was created for this order. Steffen creates it in the DPD portal, or call DPD on ' + DPD_PHONE + '.' }));
      if (j.packed) acts.appendChild(out ? btn('Undo: not handed over', function () { act('job_step', j, msgs, '', { step: 'handed_dpd', undo: true }); }, true) : btn('Handed to DPD', function () { act('job_step', j, msgs, 'Marked as handed to DPD.', { step: 'handed_dpd' }); }));
    } else if (j.delivery === 'bolt') {
      if (!out) d.appendChild(el('p', { style: 'margin:0;font-size:14px;padding:10px 12px;background:#173325' }, [el('strong', { text: 'Bolt courier' }), el('br'),
        '1. Pack it chilled with cold packs: a gel bag, or a styrofoam box for bigger orders.', el('br'),
        '2. Book a Bolt courier on Dirva\'s Bolt account (Bolt app → Send / Courier) from Dirva, Dominikonų g. 11, to ', el('strong', { text: j.address }), '.', el('br'),
        '3. Enter the customer as recipient: ', el('strong', { text: j.name + (j.phone ? ', ' + j.phone : '') }), '. Then the customer gets Bolt\'s SMS with tracking.', el('br'),
        el('span', { style: 'font-size:13px;color:' + C.muted, text: 'Farmers & Company pays for the Bolt trips afterwards.' })]));
      if (j.packed) acts.appendChild(out ? btn('Undo: not sent', function () { act('job_step', j, msgs, '', { step: 'bolt_sent', undo: true }); }, true) : btn('Sent with Bolt', function () { act('job_step', j, msgs, 'Marked as sent with Bolt.', { step: 'bolt_sent' }); }));
    } else if (j.packed) {
      acts.appendChild(out ? btn('Undo: not collected', function () { act('job_step', j, msgs, '', { step: 'collected', undo: true }); }, true) : btn('Collected by customer', function () { act('job_step', j, msgs, 'Marked as collected.', { step: 'collected' }); }));
    }
    if (role === 'admin' && j.kind === 'manual' && !out) acts.appendChild(el('button', { type: 'button', style: 'margin-left:auto;background:none;border:0;color:' + C.bad + ';font:inherit;font-size:13px;cursor:pointer;text-decoration:underline', text: 'Cancel this order', onclick: function () {
      if (window.confirm('Cancel order ' + j.ref + '? Its tins go back into stock.')) act('job_cancel', j, msgs, 'Cancelled.');
    } }));
    if (acts.childNodes.length) d.appendChild(acts);
    d.appendChild(msgs);
    return d;
  }

  // One or more rows per product: best-before date + how many. Oldest first, filled as far as the shelf goes.
  function packForm(j, msgs) {
    var key = j.kind + j.id;
    if (!drafts[key]) {
      drafts[key] = {};
      j.items.forEach(function (i) {
        var rows = [], left = i.qty, dates = shelf[i.id] || [];
        dates.forEach(function (b) { if (left > 0) { var n = Math.min(left, b.qty); rows.push({ date: b.date, qty: n }); left -= n; } });
        if (left > 0) { if (rows.length) rows[0].qty += left; else rows.push({ date: dates[0] ? dates[0].date : '', qty: left }); }
        drafts[key][i.id] = rows;
      });
    }
    var dr = drafts[key];
    var box = el('div', { style: 'display:flex;flex-direction:column;gap:12px;padding:12px;border:1px solid ' + C.line });
    box.appendChild(el('strong', { text: 'Pack: choose the best-before date on the tins you take' }));
    j.items.forEach(function (i) {
      var dates = shelf[i.id] || [];
      var part = el('div', { style: 'display:flex;flex-direction:column;gap:6px' }, [el('div', { text: i.qty + ' × ' + i.name })]);
      dr[i.id].forEach(function (r, n) {
        var sel = el('select', { style: input + ';flex:1 1 220px;min-height:44px', 'aria-label': 'Best-before date for ' + i.name });
        dates.forEach(function (b, x) { sel.appendChild(el('option', { value: b.date, text: day(b.date) + (x === 0 ? ' (oldest)' : '') })); });
        sel.appendChild(el('option', { value: 'other', text: 'Another date…' }));
        var known = dates.some(function (b) { return b.date === r.date; });
        sel.value = known ? r.date : 'other';
        var other = el('input', { type: 'date', value: known ? '' : r.date, style: input + ';min-height:42px', 'aria-label': 'Best-before date on the tin' });
        other.hidden = known;
        sel.addEventListener('change', function () { other.hidden = sel.value !== 'other'; r.date = sel.value === 'other' ? other.value : sel.value; if (!other.hidden) other.focus(); });
        other.addEventListener('input', function () { r.date = other.value; });
        var qty = el('input', { type: 'number', min: '1', max: String(i.qty), value: String(r.qty), inputmode: 'numeric', style: input + ';width:72px;min-height:42px', 'aria-label': 'Number of tins with this date' });
        qty.addEventListener('input', function () { r.qty = Number(qty.value) || 0; });
        var rm = dr[i.id].length > 1 ? el('button', { type: 'button', 'aria-label': 'Remove this date', style: 'margin-left:auto;background:none;border:1px solid ' + C.line + ';color:inherit;padding:8px 11px;cursor:pointer', text: '✕', onclick: function () { dr[i.id].splice(n, 1); render(); } }) : null;
        part.appendChild(el('div', { style: 'display:flex;flex-direction:column;gap:6px;padding:8px 0;border-top:1px dashed ' + C.line }, [
          el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, [sel, other]),
          el('div', { style: 'display:flex;gap:8px;align-items:center' }, [qty, el('span', { text: 'tins with this date' }), rm])]));
      });
      if (i.qty > 1) part.appendChild(el('button', { type: 'button', style: 'align-self:flex-start;background:none;border:0;color:' + C.accent + ';font:inherit;font-size:14px;cursor:pointer;padding:2px 0', text: '+ Some tins have another date', onclick: function () { dr[i.id].push({ date: '', qty: 1 }); render(); } }));
      box.appendChild(part);
    });
    box.appendChild(el('div', {}, [btn(j.delivery === 'pickup' ? 'Packed and in the fridge' : 'Packed', function () {
      var picks = [], bad = '';
      j.items.forEach(function (i) {
        var sum = 0;
        dr[i.id].forEach(function (r) { if (!r.date) bad = 'Choose a date for every row.'; sum += r.qty; picks.push({ id: i.id, date: r.date, qty: r.qty }); });
        if (!bad && sum !== i.qty) bad = i.name + ': the dates add up to ' + sum + ' tins, but the order has ' + i.qty + '.';
      });
      if (bad) { say(msgs, bad, true); return; }
      act('job_pack', j, msgs, 'Saved.', { picks: picks }, function () { delete drafts[key]; });
    })]));
    return box;
  }

  function act(action, j, msgs, done, extra, then) {
    say(msgs, 'Saving…');
    call(action, Object.assign({ kind: j.kind, id: j.id }, extra || {})).then(function () { if (then) then(); return load(pw); },
      function (e) { say(msgs, e.message === 'count_mismatch' ? 'The number of tins does not match the order.' : e.message === 'not_packed' ? 'Pack it first.' : 'Something went wrong. Please try again.', true); });
  }
  function label(j, msgs) {
    say(msgs, 'Fetching the label from DPD…');
    call('job_label', { kind: j.kind, id: j.id }).then(function (r) {
      if (!r.label) { say(msgs, 'DPD returned no label. Try again in a minute.', true); return; }
      var a = el('a', { href: 'data:application/pdf;base64,' + r.label, download: 'DPD-label-' + j.ref + '.pdf' }); document.body.appendChild(a); a.click(); a.remove();
      say(msgs, 'Label downloaded.');
    }, function () { say(msgs, 'Could not get the label from DPD. Try again in a minute, or call DPD on ' + DPD_PHONE + '.', true); });
  }
  function courier(j, msgs, b) {
    b.disabled = true; say(msgs, 'Booking the DPD courier…');
    call('job_courier', { kind: j.kind, id: j.id }).then(function (r) { say(msgs, (r.existing ? 'A courier was already booked for ' : 'Courier booked for ') + r.date + (r.from ? ', ' + r.from + '–' + r.to : '') + '.'); setTimeout(function () { load(pw); }, 2000); },
      function () { b.disabled = false; say(msgs, 'DPD did not accept the booking. Call DPD on ' + DPD_PHONE + '.', true); });
  }

  // ---- Admin: create an order by hand ----
  var form = null;
  function createForm() {
    if (form) return form;
    var products = null, qty = {}, delivery = 'pickup';
    var msgs = el('div');
    var f = function (label, inp, hint) { return el('label', { style: 'display:flex;flex-direction:column;gap:4px;font-size:14px' }, [label, inp, hint ? el('span', { class: 'hint', style: 'margin:0', text: hint }) : null]); };
    var name = el('input', { style: input, autocomplete: 'off' }), phone = el('input', { style: input, type: 'tel', autocomplete: 'off' }), email = el('input', { style: input, type: 'email', autocomplete: 'off' });
    var street = el('input', { style: input, autocomplete: 'off' }), postal = el('input', { style: input, autocomplete: 'off', inputmode: 'numeric' }), city = el('input', { style: input, value: 'Vilnius', autocomplete: 'off' });
    var note = el('input', { style: input, maxlength: '300', autocomplete: 'off', placeholder: 'For Dirva or the courier, e.g. door code' });
    var total = el('input', { style: input + ';width:120px', inputmode: 'decimal', autocomplete: 'off' }), payment = el('input', { style: input, autocomplete: 'off', placeholder: 'e.g. paid by bank transfer' });
    var addr = el('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px' }, [f('Street and house', street), f('Postcode', postal), f('City', city)]);
    addr.hidden = true;
    var radios = el('div', { style: 'display:flex;flex-wrap:wrap;gap:16px' }, [['pickup', 'Customer collects in Dirva'], ['bolt', 'Bolt courier from Dirva'], ['dpd', 'DPD']].map(function (o) {
      var r = el('input', { type: 'radio', name: 'jdel', checked: o[0] === delivery, style: 'width:18px;height:18px' });
      r.addEventListener('change', function () { delivery = o[0]; addr.hidden = delivery === 'pickup'; });
      return el('label', { style: 'display:flex;gap:8px;align-items:center' }, [r, o[1]]);
    }));
    var plist = el('div', { style: 'display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px' }, [el('p', { class: 'hint', text: 'Loading products…' })]);
    function drawProducts() {
      plist.textContent = '';
      products.forEach(function (p) {
        var n = el('input', { type: 'number', min: '0', max: String(p.available == null ? 200 : p.available), value: String(qty[p.id] || 0), inputmode: 'numeric', style: input + ';width:64px', 'aria-label': p.name });
        n.addEventListener('input', function () { qty[p.id] = Math.max(0, Number(n.value) || 0); });
        plist.appendChild(el('label', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 10px;border:1px solid ' + C.line }, [
          el('span', {}, [p.name, el('br'), el('span', { style: 'font-size:12px;color:' + C.muted, text: (p.available == null ? '' : p.available + ' on the shelf') + (p.cents ? (p.available == null ? '' : ' · ') + 'shop price ' + money(p.cents) : '') })]), n]));
      });
    }
    call('job_products').then(function (d) { products = d.products || []; drawProducts(); }, function () { plist.textContent = 'Could not load the products.'; });
    var ERR = { missing: 'Write the customer\'s name and choose how it is delivered.', no_address: 'Bolt and DPD need street and city (DPD also the postcode).', no_phone: 'Bolt and DPD need the customer\'s phone number.', no_email: 'DPD needs the customer\'s email and phone.', invalid_items: 'Choose at least one product.', stock: 'Not enough on the shelf of one or more products.' };
    var send = btn('Create order and tell Dirva', function () {
      var items = Object.keys(qty).filter(function (k) { return qty[k] > 0; }).map(function (k) { return { id: k, qty: qty[k] }; });
      send.disabled = true; say(msgs, 'Creating the order…');
      call('job_create', { name: name.value, phone: phone.value, email: email.value, delivery: delivery, street: street.value, postal_code: postal.value, city: city.value, note: note.value, total: total.value, payment: payment.value, items: items }).then(function (r) {
        send.disabled = false;
        say(msgs, 'Order ' + r.ref + ' created. Dirva has a mail and an SMS.' + (delivery === 'dpd' ? (r.parcel ? ' DPD parcel ' + r.parcel + (r.pickup === 'booked' || r.pickup === 'existing' ? ', courier booked.' : '.') : ' The DPD shipment could not be created: ' + (r.dpdError || 'unknown error') + '.') : ''), delivery === 'dpd' && !r.parcel);
        [name, phone, email, street, postal, note, total, payment].forEach(function (x) { x.value = ''; }); qty = {};
        call('job_products').then(function (d) { products = d.products || []; drawProducts(); });
        load(pw);
      }, function (e) { send.disabled = false; say(msgs, (ERR[e.message] || 'Something went wrong. Please try again.') + (e.data && e.data.available ? ' On the shelf: ' + Object.keys(e.data.available).map(function (k) { return k + ' ' + e.data.available[k]; }).join(', ') + '.' : ''), true); });
    });
    form = el('details', { style: 'border:1px solid ' + C.line + ';padding:12px 14px' }, [
      el('summary', { style: 'cursor:pointer;font-weight:600', text: '+ Create an order by hand (phone, shop, friends)' }),
      el('div', { style: 'display:flex;flex-direction:column;gap:12px;margin-top:12px' }, [
        el('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px' }, [f('Customer name', name), f('Phone', phone, 'Needed for Bolt and DPD'), f('Email', email, 'Needed for DPD')]),
        el('div', {}, [el('div', { style: 'font-size:14px;margin-bottom:6px', text: 'Delivery' }), radios]), addr,
        el('div', {}, [el('div', { style: 'font-size:14px;margin-bottom:6px', text: 'Products (from Dirva\'s shelf)' }), plist]),
        f('Note', note),
        el('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px' }, [f('Amount € (optional)', total), f('Payment (only you see it)', payment)]),
        el('div', {}, [send]), msgs
      ])
    ]);
    return form;
  }

  function badge() {
    var n = jobs ? jobs.filter(function (j) { return status(j)[2]; }).length : 0;
    var b = $('nJobs'); if (b) { b.hidden = !n; b.style.display = n ? '' : 'none'; b.textContent = n; }
  }
  function load(p) {
    pw = p || pw;
    var box = $('tab-jobs');
    if (!jobs && box) { box.textContent = ''; box.appendChild(el('p', { class: 'hint', text: 'Loading orders…' })); }
    return call('job_list').then(function (d) { jobs = (d.jobs || []).map(function (j) { j.items.forEach(function (i) { i.name = String(i.name).replace(/(\d) g\b/, '$1\u00a0g'); }); return j; }); shelf = d.shelf || {}; role = d.role || 'admin'; badge(); render(); },
      function (e) { if (box) { box.textContent = ''; say(box, e.message === 'no_database' ? 'The database is not connected.' : 'Could not load the orders. Please try again.', true); } throw e; });
  }
  window.FCJobs = { load: load };
})();
