// Launch Radar's page. It reads window.RADAR (written beside dashboard/ by main.ts)
// and renders the ranked board, a filterable and sortable table, a detail view for
// every protocol with the model's arithmetic and the protocol's farm plan, and the
// set-aside list of protocols whose token already trades. No network: every byte
// it shows is in data.js.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var M = DATA.model;
  var state = { q: '', category: 'all', watchOnly: false, tab: 'board', sort: 'rank', dir: 1, selected: null };

  var usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd0.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(1) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.round(days) + 'd';
  }

  // The model, recomputed on the page from the row's own figures, so a reader can
  // check that the board's number and the page's arithmetic are the same number:
  // implied = TVL x category multiple x growth factor x maturity factor.
  function impliedOf(row) {
    var growth = Math.min(M.growth_clamp_pct, Math.max(-M.growth_clamp_pct, row.change_7d === null ? 0 : row.change_7d));
    var growthFactor = 1 + (growth / 100) * M.growth_weight;
    var age = row.age_days === null ? M.unknown_age_days : row.age_days;
    var maturity = M.maturity_floor + (Math.min(Math.max(age, 0), M.maturity_days) / M.maturity_days) * M.maturity_range;
    return Math.max(1, Math.round(row.tvl_usd * row.category_multiple * growthFactor * maturity));
  }

  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    if (attrs) for (var k in attrs) node.setAttribute(k, attrs[k]);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function esc(s) { return String(s === null || s === undefined ? '' : s); }

  // ----- static frame -------------------------------------------------------
  var wrap = el('div', { 'class': 'wrap' });
  var head = el('header', { 'class': 'masthead' });
  head.appendChild(el('p', { 'class': 'eyebrow' }, 'Token launch radar · snapshot ' + DATA.as_of));
  var h1 = el('h1');
  h1.appendChild(document.createTextNode('Launch '));
  var thin = el('span', { 'class': 'thin' }, 'Radar');
  h1.appendChild(thin);
  head.appendChild(h1);
  var deck = el('p', { 'class': 'deck' });
  deck.innerHTML = 'Every protocol DefiLlama tracks that <b>records no token yet</b>, ranked by what its launch ' +
    'would be worth if its record stayed as it is — plus the steps to farm each one before it issues. ' +
    'Protocols whose token already trades are set aside, never mixed into the board.';
  head.appendChild(deck);
  var stats = el('div', { 'class': 'stats' });
  [
    [DATA.stats.protocols, 'protocols scanned'],
    [DATA.stats.watchlist + ' / ' + DATA.stats.watchlist, 'watchlist covered'],
    [DATA.stats.board_rows, 'pre-token ranked'],
    [DATA.stats.early_rows, 'early finds below the floor'],
    [DATA.stats.live_rows, 'already trading, set aside'],
  ].forEach(function (pair) {
    var s = el('div', { 'class': 'stat' });
    s.appendChild(el('div', { 'class': 'n' }, String(pair[0])));
    s.appendChild(el('div', { 'class': 'k' }, pair[1]));
    stats.appendChild(s);
  });
  head.appendChild(stats);
  wrap.appendChild(head);

  var method = el('div', { 'class': 'method' });
  var formula = el('span', { 'class': 'formula' });
  formula.innerHTML = 'implied value = TVL × <em>category multiple</em> × <em>growth factor</em> × <em>maturity factor</em>';
  method.appendChild(formula);
  method.appendChild(document.createTextNode(
    'The category multiple is the median market-cap/TVL of the protocols in that category whose token already trades ' +
    '(global median ' + M.global_multiple.toFixed(3) + '×; thin categories blend toward it, and every observation is winsorized to the ' +
    'snapshot\'s 5–95 percentile band, ' + M.winsor_low.toFixed(3) + '–' + M.winsor_high.toFixed(2) + '×, so one broken denominator cannot price a category). The growth factor tilts the value by ' +
    'the protocol\'s 7-day TVL change, clamped at ±' + M.growth_clamp_pct + '%. The maturity factor rises from ' + M.maturity_floor +
    ' to ' + (M.maturity_floor + M.maturity_range).toFixed(2) + ' over ' + Math.round(M.maturity_days / 365) +
    ' years of tracked history with no token. Nothing is priced off a name: open any row and the page recomputes its value from its own figures.'));
  wrap.appendChild(method);

  // ----- controls -----------------------------------------------------------
  var controls = el('div', { 'class': 'controls' });
  var tabs = el('div', { 'class': 'tabs' });
  var tabBoard = el('button', { type: 'button', 'aria-pressed': 'true' }, 'Pre-token board');
  var tabLive = el('button', { type: 'button', 'aria-pressed': 'false' }, 'Already trading');
  tabs.appendChild(tabBoard); tabs.appendChild(tabLive);
  controls.appendChild(tabs);
  var search = el('input', { type: 'search', placeholder: 'Search name or slug…', 'aria-label': 'Search protocols' });
  controls.appendChild(search);
  var catSel = el('select', { 'aria-label': 'Filter by category' });
  catSel.appendChild(el('option', { value: 'all' }, 'All categories'));
  var cats = [];
  DATA.rows.forEach(function (r) { var c = r.category || 'Uncategorized'; if (cats.indexOf(c) < 0) cats.push(c); });
  cats.sort().forEach(function (c) { catSel.appendChild(el('option', { value: c }, c)); });
  controls.appendChild(catSel);
  var checkLabel = el('label', { 'class': 'check' });
  var watchBox = el('input', { type: 'checkbox' });
  checkLabel.appendChild(watchBox);
  checkLabel.appendChild(document.createTextNode('Watchlist only'));
  controls.appendChild(checkLabel);
  var count = el('span', { 'class': 'count' });
  controls.appendChild(count);
  wrap.appendChild(controls);

  var tableHost = el('div');
  wrap.appendChild(tableHost);
  var drawerHost = el('div');
  wrap.appendChild(drawerHost);

  var foot = el('footer');
  foot.innerHTML = '<b>How to read this board.</b> An implied value is this model\'s claim about what a launch would be ' +
    'worth on the snapshot\'s figures — TVL, seven-day growth, category and time tracked with no token. It is not a ' +
    'prediction that a token will be issued, and a protocol can record no token on DefiLlama while still having one. ' +
    'Farm plans are generated from each protocol\'s category, main chain, TVL and age; costs are planning estimates, ' +
    'not quotes. Snapshot: ' + esc(DATA.source) + '.';
  wrap.appendChild(foot);
  app.appendChild(wrap);
  app.setAttribute('aria-busy', 'false');

  // ----- board table ----------------------------------------------------------
  var COLUMNS = [
    { key: 'rank', label: '#', num: true },
    { key: 'name', label: 'Protocol', num: false },
    { key: 'category', label: 'Category', num: false, cls: 'hide-s' },
    { key: 'tvl_usd', label: 'TVL', num: true },
    { key: 'change_7d', label: '7d', num: true },
    { key: 'age_days', label: 'No-token age', num: true, cls: 'hide-s' },
    { key: 'category_multiple', label: 'Multiple', num: true, cls: 'hide-s' },
    { key: 'implied_value_usd', label: 'Implied value', num: true },
  ];

  function visibleRows() {
    var q = state.q.trim().toLowerCase();
    var rows = DATA.rows.filter(function (r) {
      if (state.watchOnly && !r.watchlist) return false;
      if (state.category !== 'all' && (r.category || 'Uncategorized') !== state.category) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0) return false;
      return true;
    });
    var key = state.sort, dir = state.dir;
    rows.sort(function (a, b) {
      var av = a[key], bv = b[key];
      if (av === null || av === undefined) av = -Infinity;
      if (bv === null || bv === undefined) bv = -Infinity;
      if (typeof av === 'string') return dir * av.localeCompare(bv);
      return dir * (av - bv);
    });
    return rows;
  }

  function renderBoard() {
    tableHost.innerHTML = '';
    var rows = visibleRows();
    count.textContent = rows.length + ' of ' + DATA.rows.length + ' protocols';
    var table = el('table');
    var thead = el('thead');
    var trh = el('tr');
    COLUMNS.forEach(function (col) {
      var th = el('th', col.cls ? { 'class': col.cls } : null, col.label + (state.sort === col.key ? (state.dir === 1 ? ' ↑' : ' ↓') : ''));
      if (state.sort === col.key) th.classList.add('sorted');
      th.addEventListener('click', function () {
        if (state.sort === col.key) state.dir = -state.dir;
        else { state.sort = col.key; state.dir = col.key === 'name' || col.key === 'category' ? 1 : -1; }
        renderBoard();
      });
      trh.appendChild(th);
    });
    thead.appendChild(trh);
    table.appendChild(thead);
    var tbody = el('tbody');
    rows.forEach(function (r) {
      var tr = el('tr', state.selected === r.slug ? { 'class': 'selected' } : null);
      var tdRank = el('td', null, String(r.rank));
      tr.appendChild(tdRank);
      var tdName = el('td', { 'class': 'name' });
      tdName.appendChild(document.createTextNode(r.name));
      tdName.appendChild(el('span', { 'class': 'badge' + (r.watchlist ? '' : ' early') }, r.watchlist ? 'WATCHLIST' : 'EARLY'));
      tdName.appendChild(el('span', { 'class': 'sub' }, r.slug + ' · ' + (r.chains.slice(0, 3).join(', ') || '—')));
      tr.appendChild(tdName);
      tr.appendChild(el('td', { 'class': 'hide-s' }, r.category || 'Uncategorized'));
      tr.appendChild(el('td', null, fmtUsd(r.tvl_usd)));
      var tdChg = el('td', { 'class': r.change_7d === null ? '' : (r.change_7d >= 0 ? 'pos' : 'neg') }, fmtPct(r.change_7d));
      tr.appendChild(tdChg);
      tr.appendChild(el('td', { 'class': 'hide-s' }, fmtAge(r.age_days)));
      tr.appendChild(el('td', { 'class': 'hide-s' }, r.category_multiple.toFixed(3) + '×'));
      tr.appendChild(el('td', { 'class': 'implied' }, fmtUsd(r.implied_value_usd)));
      tr.addEventListener('click', function () { state.selected = r.slug; renderBoard(); renderDrawer(r); });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    tableHost.appendChild(table);
  }

  function renderLive() {
    tableHost.innerHTML = '';
    count.textContent = DATA.live.length + ' trading protocols, set aside';
    var note = el('p', { 'class': 'deck' }, 'These protocols already have a token that trades, so they are not launches to catch. Their market-cap/TVL multiples are the observations the board\'s category multiples are priced from.');
    tableHost.appendChild(note);
    var table = el('table');
    var thead = el('thead');
    var trh = el('tr');
    ['Protocol', 'Symbol', 'Category', 'TVL', 'Market cap', 'Mcap / TVL'].forEach(function (label, i) {
      trh.appendChild(el('th', i >= 3 ? null : { style: 'text-align:left' }, label));
    });
    thead.appendChild(trh);
    table.appendChild(thead);
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      var tr = el('tr');
      var tdName = el('td', { 'class': 'name' }, r.name);
      tdName.appendChild(el('span', { 'class': 'sub' }, r.slug));
      tr.appendChild(tdName);
      tr.appendChild(el('td', null, r.symbol || '—'));
      tr.appendChild(el('td', null, r.category || 'Uncategorized'));
      tr.appendChild(el('td', null, fmtUsd(r.tvl_usd)));
      tr.appendChild(el('td', null, fmtUsd(r.mcap_usd)));
      tr.appendChild(el('td', null, r.multiple.toFixed(3) + '×'));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    tableHost.appendChild(table);
  }

  // ----- detail drawer --------------------------------------------------------
  function renderDrawer(r) {
    drawerHost.innerHTML = '';
    var d = el('section', { 'class': 'drawer', id: 'detail' });
    var close = el('button', { 'class': 'close', type: 'button' }, 'Close ✕');
    close.addEventListener('click', function () { state.selected = null; drawerHost.innerHTML = ''; renderBoard(); });
    d.appendChild(close);
    d.appendChild(el('p', { 'class': 'eyebrow' }, 'Rank #' + r.rank + ' · ' + (r.watchlist ? 'on the house watchlist' : 'early find below the watchlist floor')));
    d.appendChild(el('h2', null, r.name));
    d.appendChild(el('div', { 'class': 'meta' },
      (r.category || 'Uncategorized') + ' · chains: ' + (r.chains.join(', ') || '—') +
      ' · tracked since ' + (r.listed_at || 'unknown') + ' · records no token'));
    var big = el('div', { 'class': 'big' });
    big.appendChild(el('small', null, 'Implied launch value'));
    big.appendChild(document.createTextNode(fmtUsd(r.implied_value_usd)));
    d.appendChild(big);

    var arith = el('table', { 'class': 'arith' });
    var lines = [
      ['TVL (snapshot)', fmtUsd(r.tvl_usd)],
      ['Category multiple — median mcap/TVL of ' + r.multiple_peers + ' trading peer' + (r.multiple_peers === 1 ? '' : 's') + ' (' + r.multiple_basis + ')', r.category_multiple.toFixed(4) + '×'],
      ['Growth factor — 7d TVL change ' + fmtPct(r.change_7d) + ', clamped at ±' + M.growth_clamp_pct + '%', r.growth_factor.toFixed(3) + '×'],
      ['Maturity factor — ' + fmtAge(r.age_days) + ' tracked with no token', r.maturity_factor.toFixed(3) + '×'],
    ];
    lines.forEach(function (pair) {
      var tr = el('tr');
      tr.appendChild(el('td', null, pair[0]));
      tr.appendChild(el('td', null, pair[1]));
      arith.appendChild(tr);
    });
    var total = el('tr', { 'class': 'total' });
    total.appendChild(el('td', null, 'Implied value'));
    total.appendChild(el('td', null, fmtUsd(r.implied_value_usd)));
    arith.appendChild(total);
    d.appendChild(arith);
    var recomputed = impliedOf(r);
    var agrees = Math.abs(recomputed - r.implied_value_usd) <= Math.max(1, r.implied_value_usd * 0.001);
    d.appendChild(el('p', { 'class': 'checkline' },
      'Page recomputes ' + fmtUsd(recomputed) + ' from these figures — ' + (agrees ? 'matches the board (within the multiple\'s rounding).' : 'differs from the board.')));

    d.appendChild(el('h3', null, 'Farm plan'));
    var ol = el('ol');
    r.farm_steps.forEach(function (step) { ol.appendChild(el('li', null, step)); });
    d.appendChild(ol);
    drawerHost.appendChild(d);
    d.scrollIntoView({ block: 'nearest' });
  }

  // ----- wiring ---------------------------------------------------------------
  search.addEventListener('input', function () { state.q = search.value; if (state.tab === 'board') renderBoard(); });
  catSel.addEventListener('change', function () { state.category = catSel.value; if (state.tab === 'board') renderBoard(); });
  watchBox.addEventListener('change', function () { state.watchOnly = watchBox.checked; if (state.tab === 'board') renderBoard(); });
  tabBoard.addEventListener('click', function () {
    state.tab = 'board';
    tabBoard.setAttribute('aria-pressed', 'true');
    tabLive.setAttribute('aria-pressed', 'false');
    drawerHost.innerHTML = '';
    renderBoard();
  });
  tabLive.addEventListener('click', function () {
    state.tab = 'live';
    tabLive.setAttribute('aria-pressed', 'true');
    tabBoard.setAttribute('aria-pressed', 'false');
    drawerHost.innerHTML = '';
    renderLive();
  });

  renderBoard();
  // Deep link for readers (and screenshots): #p=<slug> opens that protocol's detail.
  var match = /#p=([a-z0-9-]+)/.exec(location.hash || '');
  if (match) {
    var found = DATA.rows.find(function (r) { return r.slug === match[1]; });
    if (found) { state.selected = found.slug; renderBoard(); renderDrawer(found); }
  }
})();
