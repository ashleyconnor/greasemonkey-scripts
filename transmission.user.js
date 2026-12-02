// ==UserScript==
// @name         Transmission Web: Better Files Tab
// @namespace    https://github.com/ashleyconnor/greasemonkey-scripts/transmission.user.js
// @version      1.0.0
// @description  Collapsible tree, name filter, status/priority filters and sorting (incl. by % downloaded) for the Inspector > Files tab in the Transmission web UI.
// @author       Ashley Connor (Claude Code)
// @match        http://*/transmission/web/*
// @match        https://*/transmission/web/*
// @run-at       document-idle
// @grant        none
// @tag          transmission bittorrent torrent-client torrent-web-ui
// @supportURL   https://github.com/ashleyconnor/greasemonkey-scripts
// @run-at       https://raw.githubusercontent.com/ashleyconnor/greasemonkey-scripts/refs/heads/main/transmission.user.js
// ==/UserScript==

(function () {
  "use strict";

  const LIST_ID = "inspector-file-list";
  const INDENT_PX = 20; // Transmission indents each level by 20px
  const PAGE_SIZE = 1500; // rows rendered before "show more"
  const STORE_KEY = "tr-file-tree-v1";

  /* ---------- settings (persisted) ---------- */
  const defaults = {
    sort: "name-asc",
    status: "all",
    prio: "any",
    flat: false,
    foldersFirst: true,
  };
  const settings = Object.assign(
    {},
    defaults,
    (() => {
      try {
        return JSON.parse(localStorage.getItem(STORE_KEY)) || {};
      } catch (e) {
        return {};
      }
    })(),
  );
  const save = () => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(settings));
    } catch (e) {
      /* ignore */
    }
  };

  /* ---------- state ---------- */
  let origList, view, toolbar, rowsEl, statsEl;
  let model = []; // every row, in original order
  let rootKey = null;
  let expanded = new Set(); // open folders (normal mode)
  let filterCollapsed = new Set(); // collapsed folders (while filtering)
  let textQuery = "";
  let renderLimit = PAGE_SIZE;
  let visibleRows = []; // rows currently rendered (index -> node)
  const collator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: "base",
  });

  /* ---------- helpers ---------- */
  const UNITS = {
    byte: 1,
    bytes: 1,
    b: 1,
    kb: 1e3,
    mb: 1e6,
    gb: 1e9,
    tb: 1e12,
    pb: 1e15,
    kib: 1024,
    mib: 1048576,
    gib: 1073741824,
    tib: 1099511627776,
  };
  function parseSize(s) {
    if (!s || /^none$/i.test(s.trim())) return 0;
    const m = s.trim().match(/^([\d.,]+)\s*([a-z]+)$/i);
    if (!m) return 0;
    return (
      parseFloat(m[1].replace(/,/g, "")) * (UNITS[m[2].toLowerCase()] || 1)
    );
  }
  function fmtSize(n) {
    if (!n) return "0 B";
    const u = ["B", "kB", "MB", "GB", "TB", "PB"];
    let i = 0;
    while (n >= 1000 && i < u.length - 1) {
      n /= 1000;
      i++;
    }
    return (
      (n >= 100 || i === 0
        ? n.toFixed(0)
        : n >= 10
          ? n.toFixed(1)
          : n.toFixed(2)) +
      " " +
      u[i]
    );
  }
  const esc = (s) =>
    s.replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
    );

  // "121.67 GB of 7.42 TB (1.6%)"  /  "None of 3.99 GB (0.0%)"  /  "64 byte of 64 byte (100%)"
  function parseProgress(text) {
    const m = text.match(/^(.*?)\s+of\s+(.*?)\s*\(([\d.,]+)%\)\s*$/i);
    if (!m) return { done: 0, total: 0, pct: 0 };
    return {
      done: parseSize(m[1]),
      total: parseSize(m[2]),
      pct: parseFloat(m[3].replace(",", ".")),
    };
  }

  /* ---------- read the app's own list into a tree ---------- */
  function buildModel() {
    const lis = origList.children;
    const nodes = [];
    const stack = [];
    for (let i = 0; i < lis.length; i++) {
      const li = lis[i];
      const nameEl = li.querySelector(
        ".inspector-torrent-file-list-entry-name",
      );
      const progEl = li.querySelector(
        ".inspector-torrent-file-list-entry-progress",
      );
      if (!nameEl || !progEl) continue;
      const depth = Math.round(
        (parseFloat(li.style.paddingLeft) || 0) / INDENT_PX,
      );
      const wantedInput = li.querySelector(".file-wanted-control");
      const prioEl = li.querySelector(".file-priority-radiobox input.checked");
      const p = parseProgress(progEl.textContent);
      const n = {
        i: nodes.length,
        el: li,
        name: nameEl.textContent,
        depth,
        wanted: !!(wantedInput && wantedInput.checked),
        mixed: !!(wantedInput && wantedInput.indeterminate),
        prio: prioEl
          ? prioEl.classList.contains("high")
            ? "high"
            : prioEl.classList.contains("low")
              ? "low"
              : "normal"
          : "normal",
        done: p.done,
        total: p.total,
        pct: p.pct,
        isDir: false,
        parent: null,
        children: [],
        path: "",
        pathLower: "",
      };
      while (stack.length && stack[stack.length - 1].depth >= depth)
        stack.pop();
      n.parent = stack.length ? stack[stack.length - 1] : null;
      if (n.parent) {
        n.parent.isDir = true;
        n.parent.children.push(n);
      }
      n.path = n.parent ? n.parent.path + "/" + n.name : n.name;
      // path relative to the torrent's top folder, so filtering "switch" doesn't match the root name
      n.rel = n.parent
        ? n.parent.parent
          ? n.parent.rel + "/" + n.name
          : n.name
        : n.name;
      n.pathLower = n.rel.toLowerCase();
      stack.push(n);
      nodes.push(n);
    }
    return nodes;
  }

  /* ---------- filtering ---------- */
  function parseQuery(q) {
    const inc = [],
      exc = [];
    q.toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .forEach((t) => {
        if (t.length > 1 && t[0] === "-") exc.push(t.slice(1));
        else inc.push(t);
      });
    return { inc, exc };
  }
  function filesMatch(n, q) {
    if (settings.status !== "all") {
      const complete = n.pct >= 100 || (n.total > 0 && n.done >= n.total);
      switch (settings.status) {
        case "downloading":
          if (!(n.wanted && !complete)) return false;
          break;
        case "wanted":
          if (!n.wanted) return false;
          break;
        case "skipped":
          if (n.wanted) return false;
          break;
        case "complete":
          if (!complete) return false;
          break;
        case "incomplete":
          if (complete) return false;
          break;
        case "partial":
          if (!(n.pct > 0 && !complete)) return false;
          break;
      }
    }
    if (settings.prio !== "any" && n.prio !== settings.prio) return false;
    if (q.inc.length || q.exc.length) {
      const p = n.pathLower;
      for (const t of q.inc) if (!p.includes(t)) return false;
      for (const t of q.exc) if (p.includes(t)) return false;
    }
    return true;
  }
  const isFiltering = () =>
    !!textQuery.trim() || settings.status !== "all" || settings.prio !== "any";

  /* ---------- sorting ---------- */
  function comparator() {
    const [key, dir] = settings.sort.split("-");
    const sign = dir === "desc" ? -1 : 1;
    return (a, b) => {
      if (settings.foldersFirst && !settings.flat && a.isDir !== b.isDir)
        return a.isDir ? -1 : 1;
      let r = 0;
      if (key === "name") r = collator.compare(a.name, b.name);
      else if (key === "pct") r = a.pct - b.pct;
      else if (key === "size") r = a.total - b.total;
      else if (key === "done") r = a.done - b.done;
      else if (key === "orig") r = a.i - b.i;
      if (r === 0 && key !== "name")
        r = collator.compare(a.name, b.name) * (key === "orig" ? 1 : sign);
      return r * sign;
    };
  }

  /* ---------- compute the rows to show ---------- */
  function computeRows() {
    const filtering = isFiltering();
    const q = parseQuery(textQuery);
    const cmp = comparator();
    const rows = [];
    const stats = { files: 0, total: 0, done: 0, all: 0 };

    // which nodes pass (files directly, folders if any descendant passes)
    const pass = new Map();
    const hasPass = (n) => {
      if (pass.has(n)) return pass.get(n);
      let ok;
      if (n.isDir) {
        ok = false;
        for (const c of n.children) if (hasPass(c)) ok = true;
      } else ok = filesMatch(n, q);
      pass.set(n, ok);
      return ok;
    };
    // iterative-safe enough: depth is small. Warm the cache.
    model.forEach((n) => {
      if (!n.isDir) {
        stats.all++;
        if (hasPass(n)) {
          stats.files++;
          stats.total += n.total;
          stats.done += n.done;
        }
      }
    });

    if (settings.flat) {
      const files = model.filter((n) => !n.isDir && pass.get(n)).sort(cmp);
      files.forEach((n) => rows.push({ n, level: 0, flat: true }));
      return { rows, stats, filtering };
    }

    const roots = model.filter((n) => !n.parent);
    const walk = (list, level) => {
      const sorted = list.filter((n) => !filtering || hasPass(n)).sort(cmp);
      for (const n of sorted) {
        rows.push({ n, level });
        if (n.isDir) {
          const open = filtering
            ? !filterCollapsed.has(n.path)
            : expanded.has(n.path);
          if (open) walk(n.children, level + 1);
        }
      }
    };
    walk(roots, 0);
    return { rows, stats, filtering };
  }

  /* ---------- render ---------- */
  function render() {
    if (!rowsEl) return;
    const { rows, stats, filtering } = computeRows();
    visibleRows = rows;
    const shown = rows.slice(0, renderLimit);
    const html = [];
    shown.forEach((r, idx) => {
      const n = r.n;
      const complete = n.pct >= 100;
      const open =
        n.isDir &&
        (filtering ? !filterCollapsed.has(n.path) : expanded.has(n.path));
      const pad = r.flat ? 6 : 6 + r.level * 14;
      const pctW = Math.max(0, Math.min(100, n.pct));
      const prioGlyph = n.prio === "high" ? "▲" : n.prio === "low" ? "▼" : "●";
      const flatPath =
        r.flat && n.parent && n.parent.parent
          ? ' <span class="trft-dim">' + esc(n.parent.rel) + "</span>"
          : "";
      html.push(
        '<div class="trft-row' +
          (n.isDir ? " dir" : "") +
          (n.wanted ? "" : " skip") +
          (complete ? " complete" : "") +
          '" data-r="' +
          idx +
          '" style="padding-left:' +
          pad +
          'px">' +
          '<div class="trft-bar" style="width:' +
          pctW +
          '%"></div>' +
          (n.isDir && !r.flat
            ? '<span class="trft-chev" data-act="toggle">' +
              (open ? "▾" : "▸") +
              "</span>"
            : '<span class="trft-chev"></span>') +
          '<input type="checkbox" class="trft-chk" data-act="want"' +
          (n.wanted ? " checked" : "") +
          (n.mixed ? ' data-mixed="1"' : "") +
          ' title="Download">' +
          '<span class="trft-name" title="' +
          esc(n.path) +
          '" data-act="' +
          (n.isDir ? "toggle" : "none") +
          '">' +
          (n.isDir ? '<span class="trft-folder">📁</span>' : "") +
          esc(n.name) +
          flatPath +
          (n.isDir
            ? ' <span class="trft-dim">(' + countLabel(n) + ")</span>"
            : "") +
          "</span>" +
          '<span class="trft-size">' +
          fmtSize(n.total) +
          "</span>" +
          '<span class="trft-pct">' +
          (n.pct >= 100 ? "100" : n.pct.toFixed(1)) +
          "%</span>" +
          '<span class="trft-prio ' +
          n.prio +
          '" data-act="prio" title="Priority: ' +
          n.prio +
          ' (click to change)">' +
          prioGlyph +
          "</span>" +
          "</div>",
      );
    });
    if (rows.length > shown.length) {
      html.push(
        '<div class="trft-more" data-act="more">Show ' +
          Math.min(PAGE_SIZE, rows.length - shown.length) +
          " more… (" +
          (rows.length - shown.length) +
          " hidden)</div>",
      );
    }
    if (!rows.length)
      html.push('<div class="trft-empty">No files match.</div>');

    const scroller = view.closest(".tabs-pages");
    const st = scroller ? scroller.scrollTop : 0;
    rowsEl.innerHTML = html.join("");
    rowsEl.querySelectorAll(".trft-chk[data-mixed]").forEach((c) => {
      c.indeterminate = true;
    });
    if (scroller) scroller.scrollTop = st;

    const pct = stats.total ? (stats.done / stats.total) * 100 : 0;
    statsEl.textContent =
      stats.files +
      " / " +
      stats.all +
      " files · " +
      fmtSize(stats.done) +
      " of " +
      fmtSize(stats.total) +
      " (" +
      pct.toFixed(1) +
      "%)";
  }
  // "12 folders · 340 files": direct subfolders, and all files at any depth below
  function countLabel(n) {
    let files = 0;
    (function rec(x) {
      for (const k of x.children) k.isDir ? rec(k) : files++;
    })(n);
    const dirs = n.children.reduce((a, k) => a + (k.isDir ? 1 : 0), 0);
    const parts = [];
    if (dirs) parts.push(dirs + (dirs === 1 ? " folder" : " folders"));
    parts.push(files + (files === 1 ? " file" : " files"));
    return parts.join(" · ");
  }

  /* ---------- sync with the app's list ---------- */
  let syncTimer = null;
  function scheduleSync() {
    if (syncTimer) return;
    syncTimer = setTimeout(() => {
      syncTimer = null;
      sync();
    }, 250);
  }
  function sync() {
    if (!origList.isConnected) return;
    model = buildModel();
    const root = model.length ? model[0].path : null;
    if (root !== rootKey) {
      // a different torrent was selected
      rootKey = root;
      expanded = new Set(root ? [root] : []);
      filterCollapsed = new Set();
      renderLimit = PAGE_SIZE;
    }
    render();
  }

  /* ---------- interaction ---------- */
  function onRowsClick(ev) {
    const t = ev.target.closest("[data-act]");
    if (!t) return;
    const act = t.dataset.act;
    if (act === "more") {
      renderLimit += PAGE_SIZE;
      render();
      return;
    }
    const rowEl = t.closest(".trft-row");
    if (!rowEl) return;
    const r = visibleRows[+rowEl.dataset.r];
    if (!r) return;
    const n = r.n;
    if (!n.el.isConnected) {
      sync();
      return;
    }
    if (act === "toggle") {
      const set = isFiltering() ? filterCollapsed : expanded;
      const wantOpenSet = isFiltering() ? false : true; // filterCollapsed holds *closed* folders
      if (set.has(n.path)) set.delete(n.path);
      else set.add(n.path);
      void wantOpenSet;
      render();
    } else if (act === "want") {
      const inp = n.el.querySelector(".file-wanted-control");
      if (inp) inp.click(); // let Transmission send the RPC
      setTimeout(sync, 600);
    } else if (act === "prio") {
      const next = { normal: "high", high: "low", low: "normal" }[n.prio];
      const radio = n.el.querySelector(".file-priority-radiobox input." + next);
      if (radio) radio.click();
      setTimeout(sync, 600);
    }
  }
  function setAllOpen(open) {
    if (isFiltering()) {
      filterCollapsed = new Set();
      if (!open)
        model.forEach((n) => {
          if (n.isDir) filterCollapsed.add(n.path);
        });
    } else {
      expanded = new Set();
      if (open)
        model.forEach((n) => {
          if (n.isDir) expanded.add(n.path);
        });
      else if (model.length) expanded.add(model[0].path);
    }
    renderLimit = PAGE_SIZE;
    render();
  }

  /* ---------- UI construction ---------- */
  const OPT = (v, label, cur) =>
    '<option value="' +
    v +
    '"' +
    (v === cur ? " selected" : "") +
    ">" +
    label +
    "</option>";

  function build() {
    const style = document.createElement("style");
    style.textContent = `
      #${LIST_ID}.trft-hidden { display: none !important; }
      #trft { font-size: 13px; }
      #trft .trft-toolbar { position: sticky; top: 0; z-index: 3; padding: 6px 4px; background: var(--color-bg-primary, Canvas);
        border-bottom: 1px solid var(--color-border-default, #888); display: flex; flex-direction: column; gap: 5px; }
      #trft .trft-line { display: flex; gap: 5px; align-items: center; flex-wrap: wrap; }
      #trft input[type=search] { flex: 1 1 140px; min-width: 100px; padding: 3px 6px; }
      #trft select, #trft button { padding: 2px 4px; font-size: 12px; cursor: pointer; }
      #trft label.trft-chk-lbl { font-size: 12px; display: inline-flex; gap: 3px; align-items: center; cursor: pointer; }
      #trft .trft-stats { font-size: 12px; opacity: .75; }
      #trft .trft-row { position: relative; display: flex; align-items: center; gap: 5px; padding: 3px 6px 3px 6px; min-height: 24px;
        border-bottom: 1px solid color-mix(in srgb, currentColor 8%, transparent); }
      #trft .trft-row:hover { background: var(--color-bg-hover, rgba(128,128,128,.15)); }
      #trft .trft-row.skip .trft-name, #trft .trft-row.skip .trft-size, #trft .trft-row.skip .trft-pct { opacity: .5; }
      #trft .trft-bar { position: absolute; left: 0; top: 0; bottom: 0; background: rgba(60,170,90,.20); pointer-events: none; }
      #trft .trft-row.complete .trft-bar { background: rgba(60,170,90,.32); }
      #trft .trft-row > * { position: relative; }
      #trft .trft-row > .trft-bar { position: absolute; }
      #trft .trft-chev { width: 14px; flex: none; text-align: center; cursor: pointer; user-select: none; }
      #trft .trft-chk { flex: none; margin: 0; cursor: pointer; }
      #trft .trft-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: default; }
      #trft .trft-row.dir .trft-name { font-weight: 600; cursor: pointer; }
      #trft .trft-folder { margin-right: 4px; }
      #trft .trft-dim { opacity: .55; font-weight: 400; }
      #trft .trft-size { flex: none; width: 62px; text-align: right; font-size: 12px; opacity: .75; }
      #trft .trft-pct { flex: none; width: 46px; text-align: right; font-size: 12px; font-variant-numeric: tabular-nums; }
      #trft .trft-prio { flex: none; width: 16px; text-align: center; cursor: pointer; font-size: 10px; user-select: none; opacity: .6; }
      #trft .trft-prio.high { color: #e2a400; opacity: 1; }
      #trft .trft-prio.low { color: #4a90e2; opacity: 1; }
      #trft .trft-more, #trft .trft-empty { padding: 10px; text-align: center; opacity: .8; }
      #trft .trft-more { cursor: pointer; text-decoration: underline; }
    `;
    document.head.appendChild(style);

    view = document.createElement("div");
    view.id = "trft";
    view.innerHTML =
      '<div class="trft-toolbar">' +
      '<div class="trft-line">' +
      '<input type="search" class="trft-q" placeholder="Filter by name…  (space = AND, -word = exclude)">' +
      "</div>" +
      '<div class="trft-line">' +
      '<select class="trft-status" title="Status filter">' +
      OPT("all", "All files", settings.status) +
      OPT("downloading", "Downloading (wanted, unfinished)", settings.status) +
      OPT("skipped", "Not downloading (skipped)", settings.status) +
      OPT("wanted", "Wanted (incl. finished)", settings.status) +
      OPT("partial", "Partially downloaded", settings.status) +
      OPT("incomplete", "Incomplete", settings.status) +
      OPT("complete", "Complete", settings.status) +
      "</select>" +
      '<select class="trft-prio-f" title="Priority filter">' +
      OPT("any", "Any priority", settings.prio) +
      OPT("high", "High", settings.prio) +
      OPT("normal", "Normal", settings.prio) +
      OPT("low", "Low", settings.prio) +
      "</select>" +
      '<select class="trft-sort" title="Sort">' +
      OPT("name-asc", "Name A→Z", settings.sort) +
      OPT("name-desc", "Name Z→A", settings.sort) +
      OPT("pct-desc", "Progress % high→low", settings.sort) +
      OPT("pct-asc", "Progress % low→high", settings.sort) +
      OPT("done-desc", "Downloaded size ↓", settings.sort) +
      OPT("done-asc", "Downloaded size ↑", settings.sort) +
      OPT("size-desc", "File size ↓", settings.sort) +
      OPT("size-asc", "File size ↑", settings.sort) +
      OPT("orig-asc", "Original order", settings.sort) +
      "</select>" +
      "</div>" +
      '<div class="trft-line">' +
      '<button class="trft-expand" type="button">Expand all</button>' +
      '<button class="trft-collapse" type="button">Collapse all</button>' +
      '<label class="trft-chk-lbl"><input type="checkbox" class="trft-flat"' +
      (settings.flat ? " checked" : "") +
      "> Flat</label>" +
      '<label class="trft-chk-lbl"><input type="checkbox" class="trft-ff"' +
      (settings.foldersFirst ? " checked" : "") +
      "> Folders first</label>" +
      '<label class="trft-chk-lbl"><input type="checkbox" class="trft-orig"> Original list</label>' +
      "</div>" +
      '<div class="trft-stats"></div>' +
      "</div>" +
      '<div class="trft-rows"></div>';
    origList.parentElement.insertBefore(view, origList);
    origList.classList.add("trft-hidden");

    toolbar = view.querySelector(".trft-toolbar");
    rowsEl = view.querySelector(".trft-rows");
    statsEl = view.querySelector(".trft-stats");

    const q = view.querySelector(".trft-q");
    let qTimer;
    q.addEventListener("input", () => {
      clearTimeout(qTimer);
      qTimer = setTimeout(() => {
        textQuery = q.value;
        renderLimit = PAGE_SIZE;
        filterCollapsed = new Set();
        render();
      }, 150);
    });
    const bind = (sel, key, transform) =>
      view.querySelector(sel).addEventListener("change", (e) => {
        settings[key] = transform ? transform(e.target) : e.target.value;
        save();
        renderLimit = PAGE_SIZE;
        filterCollapsed = new Set();
        render();
      });
    bind(".trft-status", "status");
    bind(".trft-prio-f", "prio");
    bind(".trft-sort", "sort");
    bind(".trft-flat", "flat", (el) => el.checked);
    bind(".trft-ff", "foldersFirst", (el) => el.checked);
    view
      .querySelector(".trft-expand")
      .addEventListener("click", () => setAllOpen(true));
    view
      .querySelector(".trft-collapse")
      .addEventListener("click", () => setAllOpen(false));
    view.querySelector(".trft-orig").addEventListener("change", (e) => {
      // escape hatch: show Transmission's own list
      origList.classList.toggle("trft-hidden", !e.target.checked);
      rowsEl.style.display = e.target.checked ? "none" : "";
    });
    rowsEl.addEventListener("click", onRowsClick);
  }

  /* ---------- boot ---------- */
  function init(list) {
    origList = list;
    build();
    new MutationObserver(scheduleSync).observe(origList, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    sync();
  }

  function waitForList() {
    const found = document.getElementById(LIST_ID);
    if (found) return init(found);
    const mo = new MutationObserver(() => {
      const el = document.getElementById(LIST_ID);
      if (el) {
        mo.disconnect();
        init(el);
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }
  waitForList();
})();
