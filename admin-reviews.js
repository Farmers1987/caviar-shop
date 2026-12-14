// Admin: customer reviews. New reviews wait here; approve to show them on the shop.
// Reject only spam or abusive text: low ratings are shown like any other (Google and EU rules).
(function () {
  var pw = '', list = null, names = {}, minShown = 3, filter = 'pending';
  var $ = function (id) { return document.getElementById(id); };
  var C = { line: '#274536', soft: '#D5DACF', accent: '#8FD3A8', warn: '#f6e7b0', bad: '#F3B6A8', done: '#B8E6C8', gold: '#E4C877' };
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') e.textContent = v;
      else if (k === 'style') e.setAttribute('style', v);
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    });
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function btn(text, onclick, ghost) { return el('button', { type: 'button', style: 'padding:9px 13px;font:inherit;cursor:pointer;border:1px solid ' + C.accent + ';background:' + (ghost ? 'none' : C.accent) + ';color:' + (ghost ? C.accent : '#0E2219') + ';font-weight:600', text: text, onclick: onclick }); }
  function call(body) {
    return fetch('/api/admin-stock?action=reviews', { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Admin-Password': pw }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || 'failed'); return d; }); });
  }
  function stars(n) { return '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n); }
  var ST = { pending: ['Waiting', C.warn], approved: ['Shown on the shop', C.done], rejected: ['Rejected', C.bad] };

  function summary() {
    return Object.keys(names).map(function (c) {
      var rs = list.filter(function (r) { return r.status === 'approved' && r.ratings[c]; });
      var avg = rs.length ? (rs.reduce(function (a, r) { return a + r.ratings[c]; }, 0) / rs.length).toFixed(1) : '–';
      return el('div', { style: 'padding:10px 14px;border:1px solid ' + C.line + ';min-width:150px' }, [
        el('div', { style: 'font-size:13px;color:' + C.soft, text: names[c] }),
        el('div', { style: 'font-size:20px;font-weight:600', text: avg + (rs.length ? ' ★' : '') }),
        el('div', { style: 'font-size:12px;color:' + C.soft, text: rs.length + ' approved' + (rs.length < minShown ? ' · shows from ' + minShown : ' · shown') })
      ]);
    });
  }
  function render() {
    var box = $('tab-reviews'); box.textContent = '';
    box.appendChild(el('h1', { text: 'Reviews' }));
    box.appendChild(el('p', { class: 'hint', text: 'Customers get one mail a few days after delivery or collection. Approve each review to show it on the shop. Reject only spam or abusive text: low ratings must be shown too (Google and EU rules). A caviar shows its rating from ' + minShown + ' approved reviews.' }));
    box.appendChild(el('div', { style: 'display:flex;gap:10px;flex-wrap:wrap;margin:0 0 16px' }, summary()));
    var F = [['pending', 'Waiting'], ['approved', 'Shown'], ['rejected', 'Rejected'], ['all', 'All']];
    box.appendChild(el('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px' }, F.map(function (f) {
      var on = filter === f[0], n = list.filter(function (r) { return f[0] === 'all' || r.status === f[0]; }).length;
      return el('button', { type: 'button', 'aria-pressed': String(on), style: 'padding:8px 12px;font:inherit;cursor:pointer;border:1px solid ' + (on ? C.accent : '#4C6A59') + ';background:' + (on ? C.accent : 'none') + ';color:' + (on ? '#0E2219' : 'inherit') + ';font-weight:' + (on ? 600 : 400), text: f[1] + ' · ' + n, onclick: function () { filter = f[0]; render(); } });
    })));
    var rows = list.filter(function (r) { return filter === 'all' || r.status === filter; });
    if (!rows.length) { box.appendChild(el('p', { class: 'hint', text: filter === 'pending' ? 'No new reviews.' : 'No reviews here.' })); return; }
    rows.forEach(function (r) {
      var st = ST[r.status] || [r.status, C.soft];
      var acts = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' }, [
        r.status !== 'approved' ? btn('Approve', function () { set(r.id, 'approve', this); }) : null,
        r.status !== 'rejected' ? btn(r.status === 'approved' ? 'Hide (spam/abuse)' : 'Reject (spam/abuse)', function () { set(r.id, 'reject', this); }, true) : null,
        r.status === 'rejected' ? btn('Back to waiting', function () { set(r.id, 'pending', this); }, true) : null
      ]);
      box.appendChild(el('div', { style: 'border:1px solid ' + C.line + ';padding:14px;margin-bottom:8px' }, [
        el('div', { style: 'display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap' }, [
          el('strong', { text: 'Order ' + r.id + ' · ' + (r.name || 'no name') + ' · ' + r.lang.toUpperCase() }),
          el('span', { style: 'display:inline-block;padding:2px 8px;font-size:12px;font-weight:600;color:#0E2219;background:' + st[1], text: st[0] })
        ]),
        el('div', { style: 'margin-top:6px;font-size:13px;color:' + C.soft, text: new Date(r.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) }),
        el('div', { style: 'margin-top:8px' }, Object.keys(r.ratings).map(function (c) { return el('div', {}, [el('span', { style: 'color:' + C.gold + ';letter-spacing:2px', text: stars(r.ratings[c]) }), ' ' + (names[c] || c)]); })),
        r.text ? el('p', { style: 'margin:10px 0 0;white-space:pre-wrap', text: r.text }) : el('p', { class: 'hint', style: 'margin:10px 0 0', text: 'No text.' }),
        acts
      ]));
    });
  }
  function set(id, what, b) {
    b.disabled = true;
    call({ id: id, set: what }).then(function (d) { list = d.reviews; badge(); render(); }, function () { b.disabled = false; alertBox('Could not save. Please try again.'); });
  }
  function alertBox(t) { var p = el('p', { class: 'note', role: 'alert', style: 'border-color:' + C.bad, text: t }); $('tab-reviews').insertBefore(p, $('tab-reviews').firstChild); }
  function badge() { var n = list ? list.filter(function (r) { return r.status === 'pending'; }).length : 0; var b = $('nRev'); if (b) { b.hidden = !n; b.textContent = n; } }
  function load(p) {
    pw = p || pw;
    var box = $('tab-reviews');
    if (!list) { box.textContent = ''; box.appendChild(el('p', { class: 'hint', text: 'Loading reviews…' })); }
    return call().then(function (d) { list = d.reviews || []; names = d.names || {}; minShown = d.minShown || 3; badge(); render(); }, function (e) { box.textContent = ''; alertBox('Could not load the reviews. Please try again.'); throw e; });
  }
  function count(p) { pw = p || pw; call().then(function (d) { list = d.reviews || []; names = d.names || {}; minShown = d.minShown || 3; badge(); }, function () {}); }
  window.FCReviews = { load: load, count: count };
})();
