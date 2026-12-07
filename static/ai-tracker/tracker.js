/* U.S. Federal AI Regulation Tracker
 * Reads ai_regulations.json (built by tools/ai-tracker/update.py) and renders
 * filters, two charts, a joint-action table, and the record list.
 * No external libraries. */
(function () {
  "use strict";

  var root = document.getElementById("ai-tracker");
  if (!root) return;
  var DATA_URL = root.getAttribute("data-src");

  var STAGES = ["Early stage", "Proposed", "Final", "Guidance", "Withdrawn"];
  var STAGE_CLASS = { "Early stage": "s-early", "Proposed": "s-proposed", "Final": "s-final", "Guidance": "s-guidance", "Withdrawn": "s-withdrawn" };
  var PAGE = 25;

  var DATA = null;
  var state = { from: null, to: null, agency: "", stages: STAGES.slice(), topic: "", q: "", joint: false, body: false, shown: PAGE };

  var $ = function (sel) { return root.querySelector(sel); };
  var el = function (tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  };
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function fmtDate(iso) {
    if (!iso) return "";
    var p = iso.split("-");
    return MONTHS[+p[1] - 1] + " " + (+p[2]) + ", " + p[0];
  }
  function agencyLabel(a) { return a.name + (a.parent ? " (" + a.parent + ")" : ""); }
  function isDark() { return document.documentElement.classList.contains("dark"); }

  /* ------------------------------------------------------------ tooltip */
  var tip = el("div", "aitr-tip");
  tip.setAttribute("role", "tooltip");
  document.body.appendChild(tip);
  function showTip(html, evt) {
    tip.innerHTML = html;
    tip.style.display = "block";
    var pad = 14, w = tip.offsetWidth, h = tip.offsetHeight;
    var x = evt.clientX + pad, y = evt.clientY + pad;
    if (x + w > window.innerWidth - 8) x = evt.clientX - w - pad;
    if (y + h > window.innerHeight - 8) y = evt.clientY - h - pad;
    tip.style.left = x + "px";
    tip.style.top = y + "px";
  }
  function hideTip() { tip.style.display = "none"; }

  /* ------------------------------------------------------------ state <-> URL */
  function readURL() {
    var p = new URLSearchParams(location.search);
    if (p.get("from")) state.from = +p.get("from");
    if (p.get("to")) state.to = +p.get("to");
    if (p.get("agency")) state.agency = p.get("agency");
    if (p.get("stage")) state.stages = p.get("stage").split("|").filter(function (s) { return STAGES.indexOf(s) >= 0; });
    if (p.get("topic")) state.topic = p.get("topic");
    if (p.get("q")) state.q = p.get("q");
    if (p.get("joint") === "1") state.joint = true;
    if (p.get("body") === "1") state.body = true;
  }
  function writeURL() {
    var p = new URLSearchParams();
    if (state.from !== DATA.minYear) p.set("from", state.from);
    if (state.to !== DATA.maxYear) p.set("to", state.to);
    if (state.agency) p.set("agency", state.agency);
    if (state.stages.length !== STAGES.length) p.set("stage", state.stages.join("|"));
    if (state.topic) p.set("topic", state.topic);
    if (state.q) p.set("q", state.q);
    if (state.joint) p.set("joint", "1");
    if (state.body) p.set("body", "1");
    var qs = p.toString();
    history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash);
  }

  /* ------------------------------------------------------------ filtering */
  function matches(r, opts) {
    opts = opts || {};
    if (!opts.ignoreYear && (r.year < state.from || r.year > state.to)) return false;
    if (state.stages.indexOf(r.stage) < 0) return false;
    if (state.agency && !r.agencies.some(function (a) { return a.name === state.agency; })) return false;
    if (state.topic && r.topics.indexOf(state.topic) < 0) return false;
    if (state.joint && !r.joint) return false;
    if (!state.body && r.basis === "Full text") return false;
    if (state.q) {
      var hay = (r.title + " " + r.summary + " " + r.agencies.map(function (a) { return a.name + " " + a.short; }).join(" ") +
        " " + (r.docket || "") + " " + r.rin.join(" ") + " " + (r.eo_refs || []).join(" ")).toLowerCase();
      var terms = state.q.toLowerCase().split(/\s+/).filter(Boolean);
      for (var i = 0; i < terms.length; i++) if (hay.indexOf(terms[i]) < 0) return false;
    }
    return true;
  }

  /* ------------------------------------------------------------ controls */
  function buildControls() {
    var years = [];
    for (var y = DATA.minYear; y <= DATA.maxYear; y++) years.push(y);
    ["#aitr-from", "#aitr-to"].forEach(function (id) {
      var s = $(id);
      s.innerHTML = years.map(function (y) { return '<option value="' + y + '">' + y + "</option>"; }).join("");
    });

    var counts = {};
    DATA.records.forEach(function (r) { r.agencies.forEach(function (a) { counts[a.name] = (counts[a.name] || 0) + 1; }); });
    var names = Object.keys(counts).sort(function (a, b) { return a.localeCompare(b); });
    $("#aitr-agency").innerHTML = '<option value="">All agencies</option>' +
      names.map(function (n) { return '<option value="' + esc(n) + '">' + esc(n) + " (" + counts[n] + ")</option>"; }).join("");

    var tcounts = {};
    DATA.records.forEach(function (r) { r.topics.forEach(function (t) { tcounts[t] = (tcounts[t] || 0) + 1; }); });
    $("#aitr-topic").innerHTML = '<option value="">All topics</option>' +
      DATA.topics.filter(function (t) { return tcounts[t]; })
        .map(function (t) { return '<option value="' + esc(t) + '">' + esc(t) + " (" + tcounts[t] + ")</option>"; }).join("");

    var box = $("#aitr-stages");
    box.innerHTML = STAGES.map(function (s) {
      return '<label class="aitr-check"><input type="checkbox" value="' + s + '"><span class="aitr-swatch ' +
        STAGE_CLASS[s] + '"></span>' + s + "</label>";
    }).join("");

    $("#aitr-from").addEventListener("change", function (e) { state.from = +e.target.value; if (state.to < state.from) state.to = state.from; update(); });
    $("#aitr-to").addEventListener("change", function (e) { state.to = +e.target.value; if (state.from > state.to) state.from = state.to; update(); });
    $("#aitr-agency").addEventListener("change", function (e) { state.agency = e.target.value; update(); });
    $("#aitr-topic").addEventListener("change", function (e) { state.topic = e.target.value; update(); });
    $("#aitr-joint").addEventListener("change", function (e) { state.joint = e.target.checked; update(); });
    $("#aitr-body").addEventListener("change", function (e) { state.body = e.target.checked; update(); });
    box.addEventListener("change", function () {
      state.stages = Array.prototype.filter.call(box.querySelectorAll("input"), function (i) { return i.checked; })
        .map(function (i) { return i.value; });
      update();
    });
    var t;
    $("#aitr-q").addEventListener("input", function (e) {
      clearTimeout(t);
      t = setTimeout(function () { state.q = e.target.value.trim(); update(); }, 200);
    });
    $("#aitr-reset").addEventListener("click", function () {
      state = { from: DATA.minYear, to: DATA.maxYear, agency: "", stages: STAGES.slice(), topic: "", q: "", joint: false, body: false, shown: PAGE };
      update();
    });
    $("#aitr-more").addEventListener("click", function () { state.shown += PAGE; renderList(); });
    $("#aitr-csv").addEventListener("click", downloadCSV);
  }

  function syncControls() {
    $("#aitr-from").value = state.from;
    $("#aitr-to").value = state.to;
    $("#aitr-agency").value = state.agency;
    $("#aitr-topic").value = state.topic;
    $("#aitr-joint").checked = state.joint;
    $("#aitr-body").checked = state.body;
    if ($("#aitr-q").value.trim() !== state.q) $("#aitr-q").value = state.q;
    Array.prototype.forEach.call($("#aitr-stages").querySelectorAll("input"), function (i) {
      i.checked = state.stages.indexOf(i.value) >= 0;
    });
  }

  /* ------------------------------------------------------------ chart 1: actions by year */
  function niceScale(v) {
    var steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500];
    for (var i = 0; i < steps.length; i++) if (v / steps[i] <= 5) return { step: steps[i], max: Math.max(steps[i], Math.ceil(v / steps[i]) * steps[i]) };
    return { step: 1000, max: Math.ceil(v / 1000) * 1000 };
  }
  function topRounded(x, y, w, h, r) {
    r = Math.min(r, w / 2, h);
    return "M" + x + "," + (y + h) + "V" + (y + r) + "Q" + x + "," + y + " " + (x + r) + "," + y +
      "H" + (x + w - r) + "Q" + (x + w) + "," + y + " " + (x + w) + "," + (y + r) + "V" + (y + h) + "Z";
  }

  function renderYearChart(rows) {
    var host = $("#aitr-years");
    var W = Math.max(320, host.clientWidth), H = 280;
    var m = { l: 34, r: 8, t: 10, b: 58 };
    var years = [];
    for (var y = DATA.minYear; y <= DATA.maxYear; y++) years.push(y);
    var byYear = {};
    years.forEach(function (y) { byYear[y] = { total: 0 }; STAGES.forEach(function (s) { byYear[y][s] = 0; }); });
    rows.forEach(function (r) { if (byYear[r.year]) { byYear[r.year][r.stage]++; byYear[r.year].total++; } });
    var scale = niceScale(Math.max.apply(null, years.map(function (y) { return byYear[y].total; }).concat([1])));
    var max = scale.max;
    var pw = W - m.l - m.r, ph = H - m.t - m.b;
    var band = pw / years.length;
    var bw = Math.min(24, band * 0.62);
    var sy = function (v) { return m.t + ph - (v / max) * ph; };

    var svg = ['<svg viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="Number of AI regulatory actions by year and stage">'];
    var ticks = [];
    for (var tv = 0; tv <= max; tv += scale.step) ticks.push(tv);
    ticks.forEach(function (t) {
      svg.push('<line class="aitr-grid" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + sy(t) + '" y2="' + sy(t) + '"/>');
      svg.push('<text class="aitr-axis" x="' + (m.l - 6) + '" y="' + (sy(t) + 4) + '" text-anchor="end">' + Math.round(t) + "</text>");
    });
    years.forEach(function (yr, i) {
      var x = m.l + i * band + (band - bw) / 2;
      var base = sy(0), acc = 0;
      var inRange = yr >= state.from && yr <= state.to;
      var segs = STAGES.filter(function (s) { return byYear[yr][s] > 0; });
      segs.forEach(function (s, k) {
        var v = byYear[yr][s];
        var y0 = sy(acc + v), y1 = sy(acc);
        var gap = k > 0 ? 2 : 0;
        var h = Math.max(0, y1 - y0 - gap);
        var cls = "aitr-bar " + STAGE_CLASS[s] + (inRange ? "" : " is-out");
        if (k === segs.length - 1) svg.push('<path class="' + cls + '" d="' + topRounded(x, y0, bw, h, 4) + '"/>');
        else svg.push('<rect class="' + cls + '" x="' + x + '" y="' + y0 + '" width="' + bw + '" height="' + h + '"/>');
        acc += v;
      });
      if (byYear[yr].total > 0 && inRange) {
        svg.push('<text class="aitr-value" x="' + (x + bw / 2) + '" y="' + (sy(byYear[yr].total) - 6) + '" text-anchor="middle">' + byYear[yr].total + "</text>");
      }
      var showLabel = band >= 34 || i % 2 === (years.length - 1) % 2;
      if (showLabel) svg.push('<text class="aitr-axis" x="' + (m.l + i * band + band / 2) + '" y="' + (base + 16) + '" text-anchor="middle">' + yr + "</text>");
      svg.push('<rect class="aitr-hit" data-year="' + yr + '" x="' + (m.l + i * band) + '" y="' + m.t + '" width="' + band + '" height="' + (ph + 20) + '"/>');
    });
    svg.push('<line class="aitr-baseline" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + sy(0) + '" y2="' + sy(0) + '"/>');

    // Presidential documents as context markers on their own row.
    var my = H - 14;
    svg.push('<text class="aitr-axis aitr-ctx-label" x="' + m.l + '" y="' + (my - 12) + '">Presidential actions</text>');
    svg.push('<line class="aitr-grid" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + my + '" y2="' + my + '"/>');
    (DATA.context || []).forEach(function (c, idx) {
      var yr = +c.date.slice(0, 4);
      if (yr < DATA.minYear || yr > DATA.maxYear) return;
      var start = new Date(yr, 0, 1), d = new Date(c.date + "T12:00:00");
      var frac = (d - start) / (365.25 * 864e5);
      var cx = m.l + (yr - DATA.minYear + frac) * band;
      svg.push('<circle class="aitr-ctx" data-ctx="' + idx + '" cx="' + cx.toFixed(1) + '" cy="' + my + '" r="4.5"/>');
    });
    svg.push("</svg>");
    host.innerHTML = svg.join("");

    host.querySelectorAll(".aitr-hit").forEach(function (h) {
      var yr = +h.getAttribute("data-year");
      h.addEventListener("mousemove", function (e) {
        var b = byYear[yr];
        var lines = STAGES.filter(function (s) { return b[s]; }).map(function (s) {
          return '<div class="aitr-tip-row"><span class="aitr-swatch ' + STAGE_CLASS[s] + '"></span>' + s + "<b>" + b[s] + "</b></div>";
        }).join("");
        showTip('<div class="aitr-tip-title">' + yr + "</div>" + (lines || "No actions") +
          (b.total ? '<div class="aitr-tip-row aitr-tip-total">Total<b>' + b.total + "</b></div>" : "") +
          '<div class="aitr-tip-note">Click to show only ' + yr + "</div>", e);
      });
      h.addEventListener("mouseleave", hideTip);
      h.addEventListener("click", function () {
        if (state.from === yr && state.to === yr) { state.from = DATA.minYear; state.to = DATA.maxYear; }
        else { state.from = yr; state.to = yr; }
        update();
      });
    });
    host.querySelectorAll(".aitr-ctx").forEach(function (c) {
      var d = DATA.context[+c.getAttribute("data-ctx")];
      c.addEventListener("mousemove", function (e) {
        showTip('<div class="aitr-tip-title">' + fmtDate(d.date) + (d.eo ? ", Executive Order " + esc(d.eo) : "") + "</div><div>" + esc(d.title) + "</div>" +
          (d.cited_by ? '<div class="aitr-tip-note">Cited in the summaries of ' + d.cited_by + " agency actions here. Search " + esc(d.eo) + " to list them.</div>" : "") +
          '<div class="aitr-tip-note">Click to open in the Federal Register</div>', e);
      });
      c.addEventListener("mouseleave", hideTip);
      c.addEventListener("click", function () { window.open(d.url, "_blank", "noopener"); });
    });
  }

  /* ------------------------------------------------------------ chart 2: agencies by year */
  function renderAgencyGrid(rows) {
    var host = $("#aitr-agencies");
    var years = [];
    for (var y = state.from; y <= state.to; y++) years.push(y);
    var tally = {};
    rows.forEach(function (r) {
      r.agencies.forEach(function (a) {
        var t = tally[a.name] || (tally[a.name] = { a: a, total: 0, years: {} });
        t.total++;
        t.years[r.year] = (t.years[r.year] || 0) + 1;
      });
    });
    var list = Object.keys(tally).map(function (k) { return tally[k]; })
      .sort(function (a, b) { return b.total - a.total || a.a.name.localeCompare(b.a.name); });
    var limit = 15, shown = list.slice(0, limit);
    if (!shown.length) { host.innerHTML = '<p class="aitr-empty">No actions match these filters.</p>'; return; }
    var max = Math.max.apply(null, shown.map(function (t) { return Math.max.apply(null, years.map(function (y) { return t.years[y] || 0; })); }));
    var steps = max <= 4 ? [1, 2, 3, 4] : [1, Math.ceil(max * 0.25), Math.ceil(max * 0.5), Math.ceil(max * 0.75)];
    function level(v) {
      if (!v) return 0;
      var l = 1;
      for (var i = 1; i < steps.length; i++) if (v >= steps[i]) l = i + 1;
      return l;
    }
    var narrow = host.clientWidth < 600;
    var cols = (narrow ? "minmax(6.5rem, 9rem)" : "minmax(10rem, 16rem)") + " repeat(" + years.length + ", minmax(" + (narrow ? "0.9rem" : "1.4rem") + ", 1fr)) " + (narrow ? "2rem" : "3rem");
    var html = ['<div class="aitr-grid-table" style="grid-template-columns:' + cols + '" role="table" aria-label="Actions by agency and year">'];
    html.push('<div class="aitr-gh" role="columnheader"></div>');
    years.forEach(function (y, i) {
      var lab = (!narrow && years.length <= 12) || i % 2 === (years.length - 1) % 2 ? "&#8217;" + String(y).slice(2) : "";
      html.push('<div class="aitr-gh" role="columnheader" title="' + y + '">' + lab + "</div>");
    });
    html.push('<div class="aitr-gh aitr-gh-total" role="columnheader">Total</div>');
    shown.forEach(function (t) {
      html.push('<button type="button" class="aitr-gname" role="rowheader" data-agency="' + esc(t.a.name) + '" title="Filter to ' + esc(agencyLabel(t.a)) + '">' + esc(t.a.name) + "</button>");
      years.forEach(function (y) {
        var v = t.years[y] || 0;
        html.push('<div class="aitr-cell l' + level(v) + '" role="cell" data-tip="' + esc(t.a.name) + "|" + y + "|" + v + '"></div>');
      });
      html.push('<div class="aitr-gtotal" role="cell">' + t.total + "</div>");
    });
    html.push("</div>");
    var legend = '<div class="aitr-scale"><span>Actions per year</span><span class="aitr-cell l0"></span>0';
    steps.forEach(function (s, i) {
      var hi = i < steps.length - 1 ? steps[i + 1] - 1 : null;
      var lab = hi == null ? s + "+" : hi > s ? s + "&#8211;" + hi : String(s);
      legend += '<span class="aitr-cell l' + (i + 1) + '"></span>' + lab;
    });
    legend += "</div>";
    var more = list.length > limit ? '<p class="aitr-note">Showing the ' + limit + " most active of " + list.length + " agencies. Use the agency filter to see the others.</p>" : "";
    host.innerHTML = html.join("") + legend + more;

    host.querySelectorAll(".aitr-cell[data-tip]").forEach(function (c) {
      var p = c.getAttribute("data-tip").split("|");
      c.addEventListener("mousemove", function (e) {
        showTip('<div class="aitr-tip-title">' + esc(p[0]) + "</div>" + p[1] + ": " + p[2] + (p[2] === "1" ? " action" : " actions"), e);
      });
      c.addEventListener("mouseleave", hideTip);
    });
    host.querySelectorAll(".aitr-gname").forEach(function (b) {
      b.addEventListener("click", function () {
        var n = b.getAttribute("data-agency");
        state.agency = state.agency === n ? "" : n;
        update();
      });
    });
  }

  /* ------------------------------------------------------------ joint actions */
  function renderJoint(rows) {
    var host = $("#aitr-joint-list");
    var joint = rows.filter(function (r) { return r.joint; });
    var groups = {};
    joint.forEach(function (r) {
      var k = r.agencies.map(function (a) { return a.name; }).sort().join("; ");
      (groups[k] || (groups[k] = [])).push(r);
    });
    var keys = Object.keys(groups).sort(function (a, b) {
      return groups[b].length - groups[a].length || (groups[b][0].date > groups[a][0].date ? 1 : -1);
    });
    var share = rows.length ? Math.round((100 * joint.length) / rows.length) : 0;
    $("#aitr-joint-summary").textContent = joint.length
      ? joint.length + " of " + rows.length + " actions in view (" + share + "%) were issued by two or more agencies, grouped below by the agencies that issued them."
      : "No joint actions match these filters.";
    if (!keys.length) { host.innerHTML = ""; return; }
    var html = ['<table class="aitr-table"><thead><tr><th scope="col">Issuing agencies</th><th scope="col">Actions</th></tr></thead><tbody>'];
    keys.forEach(function (k) {
      var rs = groups[k].slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
      html.push('<tr><td class="aitr-coalition">' + esc(k) + "</td><td><ul class=\"aitr-plain\">" +
        rs.map(function (r) {
          return "<li>" + fmtDate(r.date) + ", " + esc(r.form.toLowerCase()) + ': <a href="' + esc(r.url) + '" target="_blank" rel="noopener">' + esc(r.title) + "</a></li>";
        }).join("") + "</ul></td></tr>");
    });
    html.push("</tbody></table>");
    host.innerHTML = html.join("");
  }

  /* ------------------------------------------------------------ record list */
  var byId = {};
  function recordHTML(r) {
    var ag = r.agencies.map(function (a) { return esc(agencyLabel(a)); }).join("; ");
    var links = ['<a href="' + esc(r.url) + '" target="_blank" rel="noopener">Federal Register' + (r.citation ? " (" + esc(r.citation) + ")" : "") + "</a>"];
    if (r.docket_url) links.push('<a href="' + esc(r.docket_url) + '" target="_blank" rel="noopener">Regulations.gov docket ' + esc(r.docket) + "</a>" +
      (r.comments ? " with " + r.comments.toLocaleString() + " comments" : ""));
    var meta = [];
    if (r.joint) meta.push('<span class="aitr-flag">Joint action</span>');
    if (r.significant) meta.push('<span class="aitr-flag">Significant</span>');
    (r.eo_refs || []).forEach(function (n) { meta.push('<span class="aitr-flag">Cites Executive Order ' + esc(n) + "</span>"); });
    if (r.basis === "Full text") meta.push('<span class="aitr-flag" title="AI terms appear ' + r.mentions + ' times in the full text but not in the title or summary">AI in body text</span>');
    var thread = "";
    var rel = (r.thread || []).map(function (id) { return byId[id]; }).filter(Boolean)
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    if (rel.length) {
      thread = '<details class="aitr-thread"><summary>Same rulemaking (RIN ' + esc(r.rin.join(", ")) + "): " + rel.length +
        (rel.length === 1 ? " other document" : " other documents") + "</summary><ul>" +
        rel.map(function (x) { return "<li>" + fmtDate(x.date) + ", " + esc(x.form.toLowerCase()) + ': <a href="' + esc(x.url) + '" target="_blank" rel="noopener">' + esc(x.title) + "</a></li>"; }).join("") +
        "</ul></details>";
    }
    return '<li class="aitr-rec">' +
      '<div class="aitr-rec-top"><span class="aitr-pill ' + STAGE_CLASS[r.stage] + '">' + r.stage + "</span>" +
      '<span class="aitr-form">' + esc(r.form) + "</span>" + '<span class="aitr-date">' + fmtDate(r.date) + "</span></div>" +
      '<h3 class="aitr-rec-title"><a href="' + esc(r.url) + '" target="_blank" rel="noopener">' + esc(r.title) + "</a></h3>" +
      '<p class="aitr-rec-agency">' + ag + "</p>" +
      '<p class="aitr-rec-topics">' + r.topics.map(function (t) { return '<span class="aitr-topic">' + esc(t) + "</span>"; }).join("") + meta.join("") + "</p>" +
      (r.summary ? '<details class="aitr-summary"><summary>Summary</summary><p>' + esc(r.summary) + "</p></details>" : "") +
      (r.note ? '<p class="aitr-rec-note">' + esc(r.note) + "</p>" : "") +
      thread +
      '<p class="aitr-rec-links">' + links.join("") + "</p></li>";
  }
  var current = [];
  function renderList() {
    var list = $("#aitr-list");
    list.innerHTML = current.slice(0, state.shown).map(recordHTML).join("");
    $("#aitr-count").textContent = current.length + (current.length === 1 ? " action" : " actions");
    var more = $("#aitr-more");
    more.hidden = current.length <= state.shown;
    more.textContent = "Show " + Math.min(PAGE, current.length - state.shown) + " more";
    if (!current.length) list.innerHTML = '<li class="aitr-empty">No actions match these filters.</li>';
  }

  function downloadCSV() {
    var cols = ["date", "stage", "form", "title", "agencies", "joint", "topics", "rin", "docket", "citation", "url"];
    var q = function (v) { v = v == null ? "" : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    var lines = [cols.join(",")].concat(current.map(function (r) {
      return [r.date, r.stage, r.form, r.title, r.agencies.map(function (a) { return a.name; }).join("; "), r.joint,
        r.topics.join("; "), r.rin.join("; "), r.docket || "", r.citation || "", r.url].map(q).join(",");
    }));
    var blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "ai_regulations_filtered.csv";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  /* ------------------------------------------------------------ update */
  function update() {
    state.shown = PAGE;
    syncControls();
    writeURL();
    current = DATA.records.filter(function (r) { return matches(r); });
    renderYearChart(DATA.records.filter(function (r) { return matches(r, { ignoreYear: true }); }));
    renderAgencyGrid(current);
    renderJoint(current);
    renderList();
  }

  function renderMeta() {
    var rs = DATA.records.filter(function (r) { return r.basis !== "Full text"; });
    var extra = DATA.records.length - rs.length;
    var agencies = {};
    rs.forEach(function (r) { r.agencies.forEach(function (a) { agencies[a.name] = 1; }); });
    $("#aitr-meta").textContent = rs.length + " actions from " + Object.keys(agencies).length + " agencies, " +
      DATA.minYear + " to " + DATA.maxYear + ", with " + extra + " more rules that discuss AI in the body text. Last updated " +
      fmtDate(DATA.generated) + ".";
    var c = DATA.criteria || {};
    var m = $("#aitr-criteria");
    if (m) {
      m.innerHTML = "<li>" + esc(c.source) + "</li><li>" + esc(c.period) + "</li>" +
        (c.inclusion || []).map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("") +
        "<li>AI terms: " + esc(c.ai_terms) + "</li>";
    }
  }

  fetch(DATA_URL, { cache: "no-cache" })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (d) {
      DATA = d;
      DATA.records.forEach(function (r) { byId[r.id] = r; });
      var ys = DATA.records.map(function (r) { return r.year; });
      DATA.minYear = Math.min.apply(null, ys);
      DATA.maxYear = Math.max(Math.max.apply(null, ys), +String(DATA.generated).slice(0, 4));
      state.from = DATA.minYear;
      state.to = DATA.maxYear;
      readURL();
      state.from = Math.max(DATA.minYear, Math.min(state.from, DATA.maxYear));
      state.to = Math.max(state.from, Math.min(state.to, DATA.maxYear));
      buildControls();
      renderMeta();
      root.classList.add("is-ready");
      update();
      var rt;
      window.addEventListener("resize", function () {
        clearTimeout(rt);
        rt = setTimeout(function () { renderYearChart(DATA.records.filter(function (r) { return matches(r, { ignoreYear: true }); })); }, 150);
      });
    })
    .catch(function () {
      $("#aitr-meta").textContent = "The tracker data could not be loaded. Please refresh the page.";
    });
})();
