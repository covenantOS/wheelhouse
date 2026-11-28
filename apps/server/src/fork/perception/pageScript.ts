/**
 * The in-page halves of perception (ARCHITECTURE-W2 2.3): an extractor the `evaluate` op runs to
 * read forms, tables, entities, sign-in hints and a structure signature off the DOM, and the
 * MutationObserver script the CDP taps install for DOM subscriptions. Text strings served to the
 * desktop via `GET /perception/scripts`, so both browsers run the same code.
 */

/** Reads page facts only — never values of secret fields, never header or cookie data. */
export const PAGE_EXTRACT_SOURCE = `function() {
  var out = { kind: {}, entities: [], tables: [], forms: [], pagination: null, signedIn: null,
    meta: { description: null, ogType: null, siteName: null }, signature: "", navLinks: 0,
    searchBoxes: 0, headingText: "", listItems: 0 };
  var text = function(el) { return (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 200); };
  try {
    var meta = document.querySelector('meta[name="description"]');
    if (meta) out.meta.description = (meta.getAttribute("content") || "").slice(0, 300);
    var og = document.querySelector('meta[property="og:type"]');
    if (og) out.meta.ogType = og.getAttribute("content");
    var ogSite = document.querySelector('meta[property="og:site_name"]');
    if (ogSite) out.meta.siteName = ogSite.getAttribute("content");
  } catch (e) {}
  try {
    document.querySelectorAll('script[type="application/ld+json"]').forEach(function(script) {
      try {
        var data = JSON.parse(script.textContent || "null");
        var list = Array.isArray(data) ? data : (data && data["@graph"] ? data["@graph"] : [data]);
        list.forEach(function(item) {
          if (!item || typeof item !== "object" || out.entities.length >= 6) return;
          var type = item["@type"];
          var name = item.name || item.headline || item.title || "";
          if (!type || !name || out.entities.some(function(e) { return e.name === String(name).slice(0, 200); })) return;
          var fields = {};
          ["price","priceCurrency","ratingValue","reviewCount","sku","brand","availability","author","datePublished","email","telephone","address"].forEach(function(k) {
            if (item[k] != null) fields[k] = typeof item[k] === "object" ? JSON.stringify(item[k]).slice(0, 200) : String(item[k]).slice(0, 200);
          });
          if (item.offers && item.offers.price != null) fields.price = String(item.offers.price);
          if (item.aggregateRating && item.aggregateRating.ratingValue != null) fields.ratingValue = String(item.aggregateRating.ratingValue);
          out.entities.push({ type: String(Array.isArray(type) ? type[0] : type).slice(0, 100), name: String(name).slice(0, 300), source: "schema.org", fields: fields });
        });
      } catch (e) {}
    });
  } catch (e) {}
  try {
    var ogTitle = document.querySelector('meta[property="og:title"]');
    if (ogTitle && out.entities.length < 6)
      out.entities.push({ type: out.meta.ogType || "page", name: (ogTitle.getAttribute("content") || "").slice(0, 300), source: "opengraph", fields: {} });
    var tel = document.body.innerHTML.match(/href="tel:([^"]{3,20})"/);
    var address = document.querySelector("address");
    if ((tel || address) && out.entities.length < 6) {
      var fields = {};
      if (tel) fields.telephone = tel[1];
      if (address) fields.address = text(address);
      out.entities.push({ type: "Organization", name: (document.title || "").split(/[|\\u2014|-]/)[0].trim().slice(0, 200), source: "nap", fields: fields });
    }
  } catch (e) {}
  try {
    var tables = document.querySelectorAll("table");
    out.tables = Array.prototype.slice.call(tables, 0, 8).map(function(table, i) {
      var headers = Array.prototype.slice.call(table.querySelectorAll("thead th, tr:first-child th"), 0, 10).map(text);
      if (headers.length === 0)
        headers = Array.prototype.slice.call(table.querySelectorAll("tr:first-child td"), 0, 10).map(text);
      return { ref: "tbl" + i, headers: headers, rowCount: table.querySelectorAll("tbody tr").length || Math.max(0, table.querySelectorAll("tr").length - 1) };
    });
    var grid = document.querySelector('[role="grid"],[role="table"]');
    if (grid && out.tables.length < 8) {
      var cols = grid.querySelectorAll('[role="columnheader"]');
      if (cols.length > 0)
        out.tables.push({ ref: "tbl" + out.tables.length, headers: Array.prototype.slice.call(cols, 0, 10).map(text), rowCount: grid.querySelectorAll('[role="row"]').length });
    }
  } catch (e) {}
  try {
    var forms = document.querySelectorAll("form");
    out.forms = Array.prototype.slice.call(forms, 0, 8).map(function(form, i) {
      var fields = [];
      form.querySelectorAll("input,select,textarea").forEach(function(el, j) {
        if (fields.length >= 16) return;
        var type = (el.getAttribute("type") || el.tagName.toLowerCase()).toLowerCase();
        if (["hidden","submit","button","image","reset","file"].indexOf(type) >= 0) return;
        var label = "";
        var id = el.getAttribute("id");
        if (id) { var l = form.querySelector('label[for="' + id + '"]'); if (l) label = text(l); }
        if (!label) { var p = el.closest("label"); if (p) label = text(p); }
        if (!label) label = el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name") || type;
        fields.push({ ref: "f" + i + "e" + j, label: String(label).slice(0, 120), type: type.slice(0, 30),
          required: el.required || el.getAttribute("aria-required") === "true",
          autocomplete: el.getAttribute("autocomplete"),
          secret: type === "password" });
      });
      var name = form.getAttribute("aria-label") || form.getAttribute("name") || form.getAttribute("id") || (form.querySelector('button[type="submit"],input[type="submit"]') || {}).value || "form " + (i + 1);
      return { ref: "form" + i, name: String(name).slice(0, 120), fields: fields };
    });
  } catch (e) {}
  try {
    var rel = document.querySelector('a[rel="next"],[aria-label*="Next"],[aria-label*="next"]');
    var cur = document.querySelector('[aria-current="page"],.pagination .active,[class*="pagination"] [aria-selected="true"]');
    var total = null;
    var pageLinks = document.querySelectorAll('[class*="pagination"] a,[role="navigation"] a');
    var nums = Array.prototype.slice.call(pageLinks).map(function(a) { return parseInt(text(a), 10); }).filter(function(n) { return !isNaN(n); });
    if (nums.length > 0) total = Math.max.apply(null, nums);
    if (rel || cur || total != null)
      out.pagination = { current: cur ? (parseInt(text(cur), 10) || 1) : 1, total: total };
  } catch (e) {}
  try {
    var pw = document.querySelector('input[type="password"]');
    var logout = document.body.innerHTML.match(/log ?out|sign ?out/i) != null;
    var avatar = document.querySelector('[class*="avatar"],[class*="profile-menu"],[data-testid*="account"],[aria-label*="account" i]') != null;
    out.signedIn = pw ? false : (logout || avatar ? true : null);
  } catch (e) {}
  try {
    out.navLinks = document.querySelectorAll("nav a,[role='navigation'] a").length;
    out.searchBoxes = document.querySelectorAll('input[type="search"],[role="searchbox"],[role="search"] input').length;
    out.listItems = document.querySelectorAll("main li,[role='main'] li").length;
    var h = document.querySelector("h1");
    out.headingText = h ? text(h) : "";
    var parts = [];
    document.querySelectorAll("main > *,[role='main'] > *,body > *").forEach(function(el) {
      if (parts.length >= 40) return;
      parts.push(el.tagName.toLowerCase());
    });
    out.signature = parts.join(",");
  } catch (e) {}
  try {
    var checks = document.querySelectorAll('input[type="checkbox"],input[type="radio"]').length;
    var ranges = document.querySelectorAll('input[type="range"],[role="slider"]').length;
    var cart = /add to (cart|bag|basket)|checkout|your (cart|bag|basket)|subtotal/i.test(document.body.innerText || "");
    out.kind = {
      login: pw ? 4 : 0,
      form: out.forms.length * 2 + (checks > 4 ? 1 : 0),
      search: out.searchBoxes * 3,
      list: (out.tables.length > 0 ? 2 : 0) + (out.listItems > 8 ? 1 : 0) + (out.pagination ? 2 : 0),
      checkout: cart ? 4 : 0,
      article: (out.entities.some(function(en) { return /article|posting|blog/i.test(en.type); }) ? 3 : 0) + (document.querySelector("article") ? 1 : 0),
      dashboard: (out.tables.length + checks + ranges > 4 && out.navLinks > 4 ? 3 : 0),
      detail: (out.entities.length > 0 ? 1 : 0) + (h ? 1 : 0),
      app: (document.querySelectorAll("[data-reactroot],[data-react-app],#root,#app,#__next").length > 0 ? 2 : 0)
    };
  } catch (e) {}
  return out;
}`;

/**
 * DOM + FormError subscriptions. `subs` is `[{id, selector, condition}]`; the script emits
 * `__slpPerceptionEmit(json)` per hit (addScriptToEvaluateOnNewDocument + Runtime.addBinding) and
 * keeps watching, so a subscription can fire repeatedly.
 */
export const DOM_OBSERVER_SOURCE = `function(subs) {
  var emit = window.__slpPerceptionEmit;
  if (typeof emit !== "function") return { installed: 0, reason: "no-binding" };
  window.__slpPerceptionSubs = window.__slpPerceptionSubs || {};
  var installed = 0;
  subs.forEach(function(sub) {
    if (window.__slpPerceptionSubs[sub.id]) return;
    var state = { id: sub.id, selector: sub.selector, condition: sub.condition,
      lastText: null, wasPresent: null, dead: false };
    window.__slpPerceptionSubs[sub.id] = state;
    var check = function() {
      if (state.dead || !document.body) return;
      var nodes;
      try { nodes = document.querySelectorAll(sub.selector); } catch (e) { state.dead = true; return; }
      var present = nodes.length > 0;
      var textSample = present ? (nodes[0].textContent || "").replace(/\\s+/g, " ").trim().slice(0, 500) : null;
      var fire = function(detail) {
        try { emit(JSON.stringify({ id: sub.id, kind: "dom", detail: detail })); } catch (e) {}
      };
      if (sub.condition === "appears" && present && state.wasPresent !== true)
        fire({ matched: true, count: nodes.length, text: textSample });
      if (sub.condition === "disappears" && !present && state.wasPresent === true)
        fire({ matched: false });
      if (sub.condition === "text-changes" && present && state.lastText !== null && textSample !== state.lastText)
        fire({ text: textSample });
      state.wasPresent = present;
      if (present) state.lastText = textSample;
    };
    var observer = new MutationObserver(function() { check(); });
    var attach = function() {
      if (document.body) observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      else setTimeout(attach, 50);
    };
    attach();
    state.observer = observer;
    setTimeout(check, 0);
    installed += 1;
  });
  if (!window.__slpPerceptionFormWatch) {
    window.__slpPerceptionFormWatch = true;
    document.addEventListener("submit", function(event) {
      setTimeout(function() {
        var form = event.target;
        if (!form) return;
        var invalid = form.querySelectorAll(":invalid,[aria-invalid='true'],.error,[class*='error'],[class*='invalid']");
        var messages = Array.prototype.slice.call(invalid, 0, 5).map(function(el) {
          return (el.validationMessage || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 200);
        }).filter(Boolean);
        if (messages.length > 0 || (form.checkValidity && !form.checkValidity()))
          try { emit(JSON.stringify({ id: null, kind: "formError", detail: { messages: messages.slice(0, 5) } })); } catch (e) {}
      }, 50);
    }, true);
  }
  return { installed: installed };
}`;

/** The binding name the tap registers before installing the observer. */
export const PERCEPTION_BINDING = "__slpPerceptionEmit";

/** The source the taps install: the observer IIFE applied to this tab's Dom subscription specs. */
export const domObserverInstall = (specs: ReadonlyArray<unknown>): string =>
  `(${DOM_OBSERVER_SOURCE})(${JSON.stringify(specs)})`;
