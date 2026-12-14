/* Cookie consent + Google Tag Manager for the caviar shop.
 *
 * Nothing from Google is loaded until the visitor accepts statistics or marketing cookies.
 * Google Consent Mode v2 is set to "denied" by default and updated from the visitor's choice,
 * so tags inside GTM know what they may do. "Reject all" is as easy as "Accept all".
 *
 * To switch tracking on, put the Tag Manager container ID below (looks like GTM-XXXXXXX).
 * GA4 itself is set up inside Tag Manager. With no ID, the banner still works but loads nothing.
 */
(function () {
  var GTM_ID = 'GTM-PSQXGJ7X'; // Tag Manager container "Farmersandcompany.lt (caviar, b2c)"
  var META_PIXEL = '1693836615781357'; // Meta dataset "Farmers & Company" (business farmers_and_company); marketing consent only
  var KEY = 'fc-consent';
  var VERSION = 2;            // raise to ask everyone again (e.g. after adding new tools). 2 = Meta Pixel added

  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  gtag('consent', 'default', {
    ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied',
    analytics_storage: 'denied', functionality_storage: 'granted', security_storage: 'granted',
    wait_for_update: 500
  });

  var T = {
    en: {
      title: 'Cookies',
      text: 'We use necessary cookies to run the shop and, with your consent, cookies that show us how the site is used and help our marketing. <span class="later">You can change this any time under "Cookie settings" at the bottom of the page.</span>',
      accept: 'Accept all', reject: 'Reject all', settings: 'Settings', save: 'Save choices',
      necessary: 'Necessary', necessaryText: 'Keep your basket and make payment work.',
      analytics: 'Statistics', analyticsText: 'Google Analytics shows us how visitors use the site, so we can improve it.',
      marketing: 'Marketing', marketingText: 'Help us measure our ads and show relevant offers.',
      policy: 'Privacy policy', policyHref: '/privacy.html', on: 'Always on'
    },
    lt: {
      title: 'Slapukai',
      text: 'Parduotuvei veikti naudojame būtinuosius slapukus, o jums sutikus – ir slapukus, padedančius suprasti, kaip naudojamasi svetaine, bei gerinti rinkodarą. <span class="later">Pasirinkimą bet kada galite pakeisti puslapio apačioje, skiltyje „Slapukų nustatymai“.</span>',
      accept: 'Priimti visus', reject: 'Atmesti visus', settings: 'Nustatymai', save: 'Išsaugoti pasirinkimą',
      necessary: 'Būtinieji', necessaryText: 'Išsaugo krepšelį ir užtikrina mokėjimą.',
      analytics: 'Statistiniai slapukai', analyticsText: 'Google Analytics parodo, kaip lankytojai naudojasi svetaine, kad galėtume ją gerinti.',
      marketing: 'Rinkodaros slapukai', marketingText: 'Padeda įvertinti mūsų reklamą ir rodyti aktualius pasiūlymus.',
      policy: 'Privatumo politika', policyHref: '/privacy-lt.html', on: 'Visada įjungti'
    }
  };
  function lang() { return (document.documentElement.lang || 'en').slice(0, 2) === 'lt' ? 'lt' : 'en'; }

  function read() {
    try { var c = JSON.parse(localStorage.getItem(KEY) || 'null'); return c && c.v === VERSION ? c : null; } catch (e) { return null; }
  }
  function store(analytics, marketing) {
    var c = { v: VERSION, analytics: !!analytics, marketing: !!marketing, at: new Date().toISOString() };
    try { localStorage.setItem(KEY, JSON.stringify(c)); } catch (e) {}
    return c;
  }
  // Meta Pixel: loaded only with marketing consent. The shop's own events (the same ones sent to
  // Google) are mirrored to Meta: page view, product view, add to cart, checkout, purchase, sign-up.
  var metaOn = false, metaSent = typeof WeakSet === 'function' ? new WeakSet() : null;
  var META_MAP = { view_item: 'ViewContent', add_to_cart: 'AddToCart', begin_checkout: 'InitiateCheckout', purchase: 'Purchase', generate_lead: 'Lead' };
  function toMeta(o) {
    if (!metaOn || !o || typeof o !== 'object' || !META_MAP[o.event] || !window.fbq) return;
    if (metaSent) { if (metaSent.has(o)) return; metaSent.add(o); }
    var e = o.ecommerce || {}, items = e.items || [];
    var data = {};
    if (items.length) {
      data.content_type = 'product';
      data.content_ids = items.map(function (i) { return i.item_id; });
      data.contents = items.map(function (i) { return { id: i.item_id, quantity: i.quantity || 1, item_price: i.price }; });
      data.num_items = items.reduce(function (a, i) { return a + (i.quantity || 1); }, 0);
    }
    if (typeof e.value === 'number') { data.value = e.value; data.currency = e.currency || 'EUR'; }
    var opts = o.event === 'purchase' && e.transaction_id ? { eventID: 'purchase-' + e.transaction_id } : o.event_id ? { eventID: String(o.event_id) } : undefined;
    window.fbq('track', META_MAP[o.event], data, opts);
  }
  function loadMeta() {
    if (metaOn || !META_PIXEL) return;
    metaOn = true;
    /* Meta's standard loader */
    !function (f, b, e, v, n, t, s) { if (f.fbq) return; n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
      if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = '2.0'; n.queue = []; t = b.createElement(e); t.async = !0; t.src = v;
      s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s); }(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
    window.fbq('init', META_PIXEL);
    window.fbq('track', 'PageView');
    (window.dataLayer || []).slice().forEach(toMeta);      // events that happened before consent
    var dl = window.dataLayer, orig = dl.push;
    dl.push = function () { var r = orig.apply(dl, arguments); for (var i = 0; i < arguments.length; i++) toMeta(arguments[i]); return r; };
  }

  var loaded = false;
  function apply(c) {
    gtag('consent', 'update', {
      analytics_storage: c.analytics ? 'granted' : 'denied',
      ad_storage: c.marketing ? 'granted' : 'denied',
      ad_user_data: c.marketing ? 'granted' : 'denied',
      ad_personalization: c.marketing ? 'granted' : 'denied'
    });
    window.dataLayer.push({ event: 'consent_update', consent_analytics: c.analytics, consent_marketing: c.marketing });
    if (c.marketing) loadMeta();
    if ((c.analytics || c.marketing) && GTM_ID && !loaded) {
      loaded = true;
      window.dataLayer.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
      var s = document.createElement('script');
      s.async = true; s.src = 'https://www.googletagmanager.com/gtm.js?id=' + encodeURIComponent(GTM_ID);
      document.head.appendChild(s);
    }
  }

  // A slim bar along the bottom of the screen (full width), so it never covers the page.
  var css = '#fc-consent{position:fixed;left:0;right:0;bottom:0;z-index:60;background:#12291E;color:#F1EEE4;border-top:1px solid #4C6A59;box-shadow:0 -12px 30px rgba(0,0,0,.35);font:14px/1.5 Inter,system-ui,sans-serif;max-height:85vh;overflow:auto}'
    + '#fc-consent .in{max-width:1180px;margin:0 auto;padding:14px 24px;display:flex;align-items:center;gap:14px 28px;flex-wrap:wrap}'
    + '#fc-consent .txt{flex:1 1 420px;min-width:0}'
    + '#fc-consent h2{display:inline;margin:0 8px 0 0;font:500 17px/1 "Barlow Condensed","Arial Narrow",sans-serif;text-transform:uppercase;letter-spacing:.06em;color:#8FD3A8}'
    + '#fc-consent p{display:inline;margin:0;color:#D5DACF}#fc-consent a{color:#F1EEE4}'
    + '#fc-consent .row{display:flex;gap:8px;flex:0 0 auto}'
    + '#fc-consent button{min-height:40px;cursor:pointer;font:600 12px Inter,system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;border:1px solid #8FD3A8;background:transparent;color:#F1EEE4;padding:8px 16px;white-space:nowrap}'
    + '#fc-consent button.primary{background:#8FD3A8;color:#0E2219}'
    + '#fc-consent button:focus-visible,#fc-consent input:focus-visible{outline:2px solid #8FD3A8;outline-offset:3px}'
    + '#fc-consent .cats{flex:1 1 100%}'
    + '#fc-consent .cat{border-top:1px solid #274536;padding:10px 0;display:flex;gap:12px;align-items:flex-start;justify-content:space-between}'
    + '#fc-consent .cat p{display:block;margin:2px 0 0;font-size:13px}#fc-consent .cat strong{font-weight:600}'
    + '#fc-consent .cat input{width:22px;height:22px;accent-color:#8FD3A8;flex:none;margin-top:2px}'
    + '#fc-consent .always{font-size:12px;color:#8FD3A8;white-space:nowrap}'
    + '@media (max-width:760px){#fc-consent .in{padding:12px 16px;gap:10px}#fc-consent .txt{flex-basis:100%;font-size:13px;line-height:1.45}#fc-consent .later{display:none}#fc-consent .row{flex:1 1 100%}#fc-consent button{flex:1 1 0;padding:8px 6px;font-size:11px;letter-spacing:.05em;min-height:40px;white-space:normal}}';

  var box = null, detailed = false;
  function close() { if (box) { box.remove(); box = null; } }
  function render(showDetails) {
    var t = T[lang()], cur = read() || { analytics: false, marketing: false };
    detailed = !!showDetails;
    if (!document.getElementById('fc-consent-css')) {
      var st = document.createElement('style'); st.id = 'fc-consent-css'; st.textContent = css; document.head.appendChild(st);
    }
    close();
    box = document.createElement('div');
    box.id = 'fc-consent'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'false'); box.setAttribute('aria-labelledby', 'fc-consent-h');
    var cats = !detailed ? '' :
      '<div class="cats"><div class="cat"><div><strong>' + t.necessary + '</strong><p>' + t.necessaryText + '</p></div><span class="always">' + t.on + '</span></div>'
      + '<div class="cat"><label for="fc-c-a"><strong>' + t.analytics + '</strong><p>' + t.analyticsText + '</p></label><input type="checkbox" id="fc-c-a"' + (cur.analytics ? ' checked' : '') + '></div>'
      + '<div class="cat" style="margin-bottom:12px"><label for="fc-c-m"><strong>' + t.marketing + '</strong><p>' + t.marketingText + '</p></label><input type="checkbox" id="fc-c-m"' + (cur.marketing ? ' checked' : '') + '></div></div>';
    box.innerHTML = '<div class="in"><div class="txt"><h2 id="fc-consent-h">' + t.title + '</h2><p>' + t.text + ' <a href="' + t.policyHref + '">' + t.policy + '</a></p></div>' + cats
      + '<div class="row">'
      + '<button type="button" data-a="reject">' + t.reject + '</button>'
      + (detailed ? '<button type="button" data-a="save">' + t.save + '</button>' : '<button type="button" data-a="settings">' + t.settings + '</button>')
      + '<button type="button" class="primary" data-a="accept">' + t.accept + '</button></div></div>';
    box.addEventListener('click', function (e) {
      var a = e.target.closest('button') && e.target.closest('button').getAttribute('data-a');
      if (!a) return;
      if (a === 'settings') { render(true); var f = document.getElementById('fc-c-a'); if (f) f.focus(); return; }
      var c = a === 'accept' ? store(true, true) : a === 'reject' ? store(false, false)
        : store(document.getElementById('fc-c-a').checked, document.getElementById('fc-c-m').checked);
      close(); apply(c);
    });
    document.body.appendChild(box);
  }

  // Public: open settings from a "Cookie settings" link, re-render after a language switch.
  window.fcConsent = {
    open: function () { render(true); },
    relabel: function () { if (box) render(detailed); },
    get: read
  };
  document.addEventListener('click', function (e) {
    var l = e.target.closest && e.target.closest('[data-cookie-settings]');
    if (l) { e.preventDefault(); render(true); }
  });

  function start() {
    var c = read();
    if (c) apply(c); else render(false);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
