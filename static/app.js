const PLATFORM_NAMES = { bilibili: "B站", xiaohongshu: "小红书", douyin: "抖音" };
const PAGE_SIZE = 16;
const IS_READONLY = !!window.READONLY_BOARD;

const SUN_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/></svg>';
const HEART_SVG = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.1 0L12 6.3l-1.7-1.7a5.5 5.5 0 0 0-7.1 8.2L12 21l8.8-8.2a5.5 5.5 0 0 0 0-8.2z"/></svg>';

const state = {
  data: null,
  view: "overview",
  theme: localStorage.getItem("sb-theme") || "light",
  globalPlatform: "all",
  days: 30,
  chartMetric: "both",
  chartType: "line",
  workPlatform: "all",
  workSort: "new",
  workOrder: "desc",
  workMode: "table",
  workSearch: "",
  workPage: 1,
  commentPlatform: "all",
  commentStatus: "all",
  commentSearch: "",
  commentSort: "time",
  polling: null,
};

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function fmtNum(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  n = Number(n);
  if (Math.abs(n) >= 100000000) return (n / 100000000).toFixed(2) + "亿";
  if (Math.abs(n) >= 10000) {
    const w = n / 10000;
    return (w >= 100 ? w.toFixed(0) : w.toFixed(1)) + "万";
  }
  return n.toLocaleString("zh-CN");
}

function fmtExact(n) {
  if (n === null || n === undefined) return "—";
  return Number(n).toLocaleString("zh-CN");
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function shortTime(iso) { return iso ? iso.slice(5, 16) : "—"; }

function relTime(cdate) {
  if (!cdate) return "";
  const d = new Date(cdate.replace(" ", "T") + ":00+08:00");
  if (Number.isNaN(d.getTime())) return cdate.slice(0, 10);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return "刚刚";
  if (diff < 3600) return Math.floor(diff / 60) + " 分钟前";
  if (diff < 86400) return Math.floor(diff / 3600) + " 小时前";
  if (diff < 7 * 86400) return Math.floor(diff / 86400) + " 天前";
  return cdate.slice(0, 10);
}

function ratePill(cur, prev, curN, prevN, N) {
  if (cur === null || prev === null || prev <= 0 || cur === undefined || prev === undefined || curN < N * 0.6 || prevN < N * 0.6) {
    return `<span class="pill-rate flat">基线积累中</span>`;
  }
  const r = Math.round(((cur - prev) / prev) * 100);
  if (r > 0) return `<span class="pill-rate up">▲ ${r}%</span>`;
  if (r < 0) return `<span class="pill-rate down">▼ ${Math.abs(r)}%</span>`;
  return `<span class="pill-rate flat">0%</span>`;
}

function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add("hidden"), 3200);
}

async function apiGet(url) { return (await fetch(url)).json(); }

async function apiPost(url, body) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  return { status: r.status, data: await r.json() };
}

// ---------------- Theme ----------------

function applyTheme(t) {
  state.theme = t;
  document.documentElement.setAttribute("data-theme", t);
  localStorage.setItem("sb-theme", t);
  const isDark = t === "dark";
  document.getElementById("btnThemeTop").innerHTML = isDark ? SUN_SVG : MOON_SVG;
  document.getElementById("themeIconSide").innerHTML = isDark ? SUN_SVG : MOON_SVG;
  document.getElementById("themeTextSide").textContent = isDark ? "浅色模式" : "深色模式";
  if (state.data) { renderChart(); renderKpis(); }
}

// ---------------- Data loading ----------------

async function loadDashboard() {
  const data = IS_READONLY
    ? await apiGet("./snapshot.json")
    : await apiGet("/api/dashboard?days=60");
  state.data = data;
  renderAll();
}

function renderAll() {
  renderSidebarAccounts();
  renderKpis();
  renderChart();
  renderShare();
  renderPlatformCards();
  renderWorks();
  renderComments();
  renderAccountCards();
}

// ---------------- Navigation ----------------

const VIEW_META = {
  overview: { title: "数据总览", desc: "跨平台社媒互动表现与每日趋势" },
  works: { title: "作品表现", desc: "浏览全部作品表现，支持榜单排序与封面卡片视图" },
  comments: { title: "评论中心", desc: "最新评论正文流与未回复管理" },
  accounts: { title: "平台账号", desc: "管理各平台连接状态、登录与单独同步" },
};

function switchView(v) {
  state.view = v;
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.getAttribute("data-view") === v));
  ["overview", "works", "comments", "accounts"].forEach((k) => {
    document.getElementById("view-" + k).classList.toggle("hidden", k !== v);
  });
  document.getElementById("viewTitle").textContent = VIEW_META[v].title;
  document.getElementById("viewDesc").textContent = VIEW_META[v].desc;
  document.getElementById("overviewFilters").style.display = v === "overview" ? "" : "none";
  document.getElementById("sidebar").classList.remove("open");
}

// ---------------- Sidebar accounts ----------------

function renderSidebarAccounts() {
  const d = state.data;
  if (!d) return;
  const box = document.getElementById("sideAccounts");
  const wt = d.work_totals || {};
  box.innerHTML = ["xiaohongshu", "bilibili", "douyin"].map((p) => {
    const st = (d.platforms && d.platforms[p]) || {};
    const name = st.account_name || PLATFORM_NAMES[p] + "账号";
    const initial = esc(PLATFORM_NAMES[p][0]);
    const dot = st.logged_in ? "ok" : "off";
    return `<button class="side-acc" data-side-acc="${p}" title="查看${PLATFORM_NAMES[p]}作品">
      <div class="acc-ava-wrap">
        <div class="acc-ava ${p}">${initial}</div>
        <div class="acc-p-badge ${p}"></div>
      </div>
      <span class="side-acc-name">${esc(name)}</span>
      <span class="side-dot ${dot}" title="${st.logged_in ? "已连接" : "未登录"}"></span>
    </button>`;
  }).join("");
  box.querySelectorAll("[data-side-acc]").forEach((b) => {
    b.onclick = () => {
      const p = b.getAttribute("data-side-acc");
      setSegActive("workPlatformSeg", p);
      state.workPlatform = p;
      state.workPage = 1;
      renderWorks();
      switchView("works");
    };
  });

  const totalWorks = Object.values(wt).reduce((a, b) => a + (b.works_count || 0), 0);
  document.getElementById("navWorksCount").textContent = totalWorks ? fmtNum(totalWorks) : "";
  const unr = (d.comment_stats || {}).xiaohongshu?.unreplied || 0;
  const nb = document.getElementById("navUnrepliedBadge");
  if (unr > 0) { nb.textContent = unr > 99 ? "99+" : unr; nb.classList.remove("hidden"); }
  else nb.classList.add("hidden");

  const times = Object.values(d.platforms || {}).map((p) => p.last_sync).filter(Boolean).sort();
  document.getElementById("sideUpdated").textContent = "最近同步 " + (times.length ? shortTime(times[times.length - 1]) : "—");
}

// ---------------- Series helpers & KPI ----------------

function getSeriesVal(item, platform, metric) {
  const suffix = metric === "like" ? "_like" : "_comment";
  if (platform === "all") {
    const vals = ["xiaohongshu", "bilibili", "douyin"]
      .map((p) => item[p + suffix])
      .filter((v) => v !== null && v !== undefined);
    return vals.length ? vals.reduce((a, b) => a + Number(b), 0) : null;
  }
  return item[platform + suffix];
}

function sparklineSvg(vals, color) {
  const pts = [];
  vals.forEach((v, i) => { if (v !== null && v !== undefined) pts.push({ i, v }); });
  if (!pts.length) return "";
  const W = 104, H = 40, pad = 3;
  const maxV = Math.max(1, ...pts.map((p) => p.v));
  const minV = Math.min(0, ...pts.map((p) => p.v));
  const span = Math.max(1, maxV - minV);
  const x = (i) => pad + (i / Math.max(1, vals.length - 1)) * (W - pad * 2);
  const y = (v) => H - pad - ((v - minV) / span) * (H - pad * 2);
  const d = pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const gid = "sp" + color.replace("#", "");
  const area = `${d} L${x(pts[pts.length - 1].i).toFixed(1)},${H} L${x(pts[0].i).toFixed(1)},${H} Z`;
  return `<svg class="kpi-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity="0.25"/><stop offset="100%" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    <path d="${area}" fill="url(#${gid})"/><path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round"/>
  </svg>`;
}

function renderKpis() {
  const d = state.data;
  if (!d) return;
  const series = d.series || [];
  const N = state.days;
  const cur = series.slice(-N);
  const prev = series.slice(-2 * N, -N);
  const gp = state.globalPlatform;

  const sumMetric = (arr, m) => {
    const vals = arr.map((it) => getSeriesVal(it, gp, m)).filter((v) => v !== null && v !== undefined);
    return { sum: vals.length ? vals.reduce((a, b) => a + Number(b), 0) : null, count: vals.length };
  };

  const lCurObj = sumMetric(cur, "like"), lPrevObj = sumMetric(prev, "like");
  const cCurObj = sumMetric(cur, "comment"), cPrevObj = sumMetric(prev, "comment");
  const lCur = lCurObj.sum, lPrev = lPrevObj.sum, cCur = cCurObj.sum, cPrev = cPrevObj.sum;

  const wt = d.work_totals || {};
  const plats = gp === "all" ? ["xiaohongshu", "bilibili", "douyin"] : [gp];
  const totLikes = plats.reduce((a, p) => a + ((wt[p] && wt[p].likes) || 0), 0);
  const totComments = plats.reduce((a, p) => a + ((wt[p] && wt[p].comments) || 0), 0);
  const totWorks = plats.reduce((a, p) => a + ((wt[p] && wt[p].works_count) || 0), 0);

  const cs = d.comment_stats || {};
  const unreadC = plats.reduce((a, p) => a + ((cs[p] && cs[p].unreplied) || 0), 0);
  const fetchedC = plats.reduce((a, p) => a + ((cs[p] && cs[p].total) || 0), 0);

  const lSpark = cur.map((it) => getSeriesVal(it, gp, "like"));
  const cSpark = cur.map((it) => getSeriesVal(it, gp, "comment"));
  const likeCol = cssVar("--like") || "#f43f5e";
  const comCol = cssVar("--comment") || "#0ea5e9";
  const labelP = gp === "all" ? "全平台" : PLATFORM_NAMES[gp];

  document.getElementById("kpiGrid").innerHTML = `
    <div class="kpi-card">
      <div class="kpi-top"><span class="kpi-label">${labelP} · 近${N}日新增点赞</span><span class="kpi-icon like">${HEART_SVG}</span></div>
      <div class="kpi-body"><div class="kpi-val">${fmtNum(lCur)}</div>${sparklineSvg(lSpark, likeCol)}</div>
      <div class="kpi-foot">${ratePill(lCur, lPrev, lCurObj.count, lPrevObj.count, N)}<span>较上一周期</span></div>
    </div>
    <div class="kpi-card">
      <div class="kpi-top"><span class="kpi-label">${labelP} · 近${N}日新增评论</span><span class="kpi-icon comment">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.3 9 9 0 0 1-3.8-.8L3 20l1-4.9A8.3 8.3 0 0 1 3 11.5a8.4 8.4 0 0 1 8.5-8.3h1a8.4 8.4 0 0 1 8.5 8.3z"/></svg>
      </span></div>
      <div class="kpi-body"><div class="kpi-val">${fmtNum(cCur)}</div>${sparklineSvg(cSpark, comCol)}</div>
      <div class="kpi-foot">${ratePill(cCur, cPrev, cCurObj.count, cPrevObj.count, N)}<span>较上一周期</span></div>
    </div>
    <div class="kpi-card">
      <div class="kpi-top"><span class="kpi-label">${labelP} · 累计收录总点赞</span><span class="kpi-icon total">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/></svg>
      </span></div>
      <div class="kpi-body"><div class="kpi-val">${fmtNum(totLikes)}</div></div>
      <div class="kpi-foot"><span>${fmtNum(totWorks)} 篇收录作品 · 篇均 ${totWorks ? Math.round(totLikes / totWorks) : 0} 赞</span></div>
    </div>
    <div class="kpi-card" style="cursor:pointer" id="kpiUnreadCard" title="点击查看评论中心">
      <div class="kpi-top"><span class="kpi-label">${labelP} · 累计收录总评论</span><span class="kpi-icon comment">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/></svg>
      </span></div>
      <div class="kpi-body"><div class="kpi-val">${fmtNum(totComments)}</div></div>
      <div class="kpi-foot"><span>已录正文 ${fetchedC} 条</span>${unreadC ? `<span class="pill-rate flat" style="background:var(--amber-soft);color:var(--amber);">未回复 ${unreadC}</span>` : ""}</div>
    </div>
  `;
  document.getElementById("kpiUnreadCard").onclick = () => switchView("comments");
}

// ---------------- Trend Chart (smooth line + bar, legend toggle, hover) ----------------

function smoothPath(pts) {
  if (pts.length < 2) return "";
  if (pts.length === 2) return `M${pts[0][0]},${pts[0][1]} L${pts[1][0]},${pts[1][1]}`;
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

function syncLegendUI() {
  document.querySelectorAll("#legendBar .legend-chip").forEach((el) => {
    const m = el.getAttribute("data-metric");
    el.classList.toggle("active", state.chartMetric === "both" || state.chartMetric === m);
  });
}

function renderChart() {
  const d = state.data;
  if (!d) return;
  const N = state.days;
  const series = (d.series || []).slice(-N);
  const p = state.globalPlatform;
  const m = state.chartMetric;

  document.getElementById("chartTitle").textContent = `${p === "all" ? "全平台合计" : PLATFORM_NAMES[p]} · 近 ${N} 天互动趋势`;

  const ptsLike = [], ptsComment = [];
  series.forEach((item, i) => {
    if (m === "both" || m === "like") {
      const v = getSeriesVal(item, p, "like");
      if (v !== null) ptsLike.push({ i, v });
    }
    if (m === "both" || m === "comment") {
      const v = getSeriesVal(item, p, "comment");
      if (v !== null) ptsComment.push({ i, v });
    }
  });

  const maxRaw = Math.max(5, ...ptsLike.map((x) => x.v), ...ptsComment.map((x) => x.v));
  const stepPow = Math.pow(10, Math.floor(Math.log10(maxRaw)));
  const niceMax = Math.ceil(maxRaw / stepPow * 2) / 2 * stepPow;

  const W = 1000, H = 300, PL = 52, PR = 20, PT = 16, PB = 32;
  const iw = W - PL - PR, ih = H - PT - PB;
  const x = (i) => PL + (series.length <= 1 ? iw / 2 : (i / (series.length - 1)) * iw);
  const y = (v) => PT + ih - (v / niceMax) * ih;
  const gridCol = cssVar("--chart-grid") || "#edf1f7";
  const txtCol = cssVar("--muted") || "#8a93a6";

  let out = `<defs>
    <linearGradient id="gLike" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#f43f5e" stop-opacity="0.20"/><stop offset="100%" stop-color="#f43f5e" stop-opacity="0"/></linearGradient>
    <linearGradient id="gCom" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0ea5e9" stop-opacity="0.18"/><stop offset="100%" stop-color="#0ea5e9" stop-opacity="0"/></linearGradient>
  </defs>`;

  for (let g = 0; g <= 4; g++) {
    const val = (niceMax / 4) * g;
    const yy = y(val);
    out += `<line x1="${PL}" x2="${W - PR}" y1="${yy}" y2="${yy}" stroke="${gridCol}" stroke-width="1" stroke-dasharray="${g === 0 ? "" : "3 4"}"/>`;
    out += `<text x="${PL - 8}" y="${yy + 4}" text-anchor="end" font-size="11" fill="${txtCol}">${fmtNum(Math.round(val))}</text>`;
  }

  const tickEvery = Math.max(1, Math.ceil(series.length / 7));
  let lastTickX = -999;
  series.forEach((item, i) => {
    if (i % tickEvery === 0 || i === series.length - 1) {
      const tx = x(i);
      if (tx - lastTickX < 46 && i !== 0) return;
      lastTickX = tx;
      out += `<text x="${tx}" y="${H - 8}" text-anchor="middle" font-size="11" fill="${txtCol}">${item.date.slice(5)}</text>`;
    }
  });

  if (state.chartType === "bar") {
    const slot = iw / Math.max(1, series.length);
    const bw = Math.min(24, Math.max(3, slot * 0.62));
    series.forEach((item, i) => {
      const lv = (m === "both" || m === "like") ? getSeriesVal(item, p, "like") : null;
      const cv = (m === "both" || m === "comment") ? getSeriesVal(item, p, "comment") : null;
      const both = m === "both";
      const w = both ? bw / 2 - 1 : bw;
      if (lv !== null) {
        const bx = both ? x(i) - bw / 2 : x(i) - w / 2;
        const h = Math.max(lv > 0 ? 2 : 0, (lv / niceMax) * ih);
        out += `<rect x="${bx.toFixed(1)}" y="${(y(lv)).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="2.5" fill="#f43f5e" opacity="0.88"/>`;
      }
      if (cv !== null) {
        const bx = both ? x(i) + 1 : x(i) - w / 2;
        const h = Math.max(cv > 0 ? 2 : 0, (cv / niceMax) * ih);
        out += `<rect x="${bx.toFixed(1)}" y="${(y(cv)).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="2.5" fill="#0ea5e9" opacity="0.88"/>`;
      }
    });
  } else {
    const drawSmooth = (pts, color, gid) => {
      if (!pts.length) return "";
      const coords = pts.map((pt) => [x(pt.i), y(pt.v)]);
      const dAttr = smoothPath(coords);
      let s = "";
      if (coords.length > 1) {
        const area = dAttr + ` L${coords[coords.length - 1][0].toFixed(1)},${y(0).toFixed(1)} L${coords[0][0].toFixed(1)},${y(0).toFixed(1)} Z`;
        s += `<path d="${area}" fill="url(#${gid})"/>`;
      }
      s += `<path d="${dAttr}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>`;
      if (pts.length === 1) s += `<circle cx="${coords[0][0]}" cy="${coords[0][1]}" r="4" fill="${color}"/>`;
      return s;
    };
    out += drawSmooth(ptsLike, "#f43f5e", "gLike");
    out += drawSmooth(ptsComment, "#0ea5e9", "gCom");
  }

  out += `<line id="hoverV" x1="0" x2="0" y1="${PT}" y2="${H - PB}" stroke="${txtCol}" stroke-width="1" stroke-dasharray="4 3" visibility="hidden"/>`;
  out += `<circle id="hDotLike" r="4.5" fill="#f43f5e" stroke="var(--card)" stroke-width="2" visibility="hidden"/>`;
  out += `<circle id="hDotCom" r="4.5" fill="#0ea5e9" stroke="var(--card)" stroke-width="2" visibility="hidden"/>`;
  out += `<rect id="hitArea" x="${PL}" y="${PT}" width="${iw}" height="${ih}" fill="transparent"/>`;

  const svg = document.getElementById("trendChart");
  svg.innerHTML = out;
  syncLegendUI();

  const tip = document.getElementById("chartTooltip");
  const hoverV = svg.querySelector("#hoverV");
  const hL = svg.querySelector("#hDotLike");
  const hC = svg.querySelector("#hDotCom");
  const hit = svg.querySelector("#hitArea");

  hit.addEventListener("mousemove", (ev) => {
    const rect = svg.getBoundingClientRect();
    const sx = ((ev.clientX - rect.left) / rect.width) * W;
    let idx = Math.max(0, Math.min(series.length - 1, Math.round(((sx - PL) / iw) * (series.length - 1))));
    const item = series[idx];
    hoverV.setAttribute("x1", x(idx)); hoverV.setAttribute("x2", x(idx));
    hoverV.setAttribute("visibility", "visible");
    const lv = getSeriesVal(item, p, "like");
    const cv = getSeriesVal(item, p, "comment");
    if (lv !== null && (m === "both" || m === "like")) { hL.setAttribute("cx", x(idx)); hL.setAttribute("cy", y(lv)); hL.setAttribute("visibility", "visible"); } else hL.setAttribute("visibility", "hidden");
    if (cv !== null && (m === "both" || m === "comment")) { hC.setAttribute("cx", x(idx)); hC.setAttribute("cy", y(cv)); hC.setAttribute("visibility", "visible"); } else hC.setAttribute("visibility", "hidden");

    let html = `<div class="tt-date">${item.date}</div>`;
    if (p === "all") {
      for (const pp of ["xiaohongshu", "bilibili", "douyin"]) {
        const a = item[pp + "_like"], b = item[pp + "_comment"];
        if (a === null && b === null) continue;
        html += `<div class="tt-row"><span>${PLATFORM_NAMES[pp]}</span><span>赞 ${a ?? "—"} / 评 ${b ?? "—"}</span></div>`;
      }
      html += `<div class="tt-row" style="border-top:1px solid #3a455e;margin-top:5px;padding-top:5px;font-weight:600;"><span>合计</span><span>赞 ${lv ?? "—"} / 评 ${cv ?? "—"}</span></div>`;
    } else {
      html += `<div class="tt-row"><span style="color:#ff8095">点赞</span><b>${lv ?? "—"}</b></div>`;
      html += `<div class="tt-row"><span style="color:#7dd3fc">评论</span><b>${cv ?? "—"}</b></div>`;
    }
    tip.innerHTML = html;
    tip.classList.remove("hidden");
    const wrapRect = document.getElementById("chartWrap").getBoundingClientRect();
    const px = (x(idx) / W) * wrapRect.width;
    tip.style.left = Math.min(wrapRect.width - 195, Math.max(0, px + 14)) + "px";
    tip.style.top = "24px";
  });
  hit.addEventListener("mouseleave", () => {
    tip.classList.add("hidden");
    hoverV.setAttribute("visibility", "hidden");
    hL.setAttribute("visibility", "hidden");
    hC.setAttribute("visibility", "hidden");
  });
}

// ---------------- Platform share bar ----------------

function renderShare() {
  const d = state.data;
  if (!d) return;
  const cur = (d.series || []).slice(-state.days);
  const sums = { xiaohongshu: 0, bilibili: 0, douyin: 0 };
  cur.forEach((it) => {
    for (const p of ["xiaohongshu", "bilibili", "douyin"]) {
      const v = it[p + "_like"];
      if (v !== null && v !== undefined) sums[p] += Number(v);
    }
  });
  const total = sums.xiaohongshu + sums.bilibili + sums.douyin;
  document.getElementById("shareTitle").textContent = `近 ${state.days} 天新增点赞平台构成（统计含官方周期数据的平台）`;
  const bar = document.getElementById("shareBar");
  const leg = document.getElementById("shareLegend");
  const colors = { xiaohongshu: "#ff2442", bilibili: "#fb7299", douyin: "#334155" };
  if (total <= 0) {
    bar.innerHTML = `<div style="width:100%;background:var(--soft)"></div>`;
    leg.innerHTML = `<span class="muted">暂无平台周期点赞数据</span>`;
    return;
  }
  bar.innerHTML = ["xiaohongshu", "bilibili", "douyin"].map((p) => {
    const pct = (sums[p] / total) * 100;
    return pct > 0 ? `<div class="share-seg" style="width:${pct}%;background:${colors[p]}" title="${PLATFORM_NAMES[p]}: ${sums[p]} (${pct.toFixed(1)}%)"></div>` : "";
  }).join("");
  leg.innerHTML = ["xiaohongshu", "bilibili", "douyin"].map((p) => {
    const pct = total ? ((sums[p] / total) * 100).toFixed(1) : "0.0";
    return `<span class="share-lg-item"><i class="dot" style="background:${colors[p]}"></i>${PLATFORM_NAMES[p]} ${pct}%（${fmtExact(sums[p])}）</span>`;
  }).join("");
}

// ---------------- Platform cards & Account cards ----------------

function renderPlatformCards() {
  const d = state.data;
  if (!d) return;
  const st = d.platforms || {};
  const wt = d.work_totals || {};
  const series = d.series || [];
  const todayRow = series[series.length - 1] || {};
  const yestRow = series[series.length - 2] || {};
  const N = state.days;
  const cur = series.slice(-N);

  const sumP = (p, m) => {
    const vals = cur.map((it) => it[p + "_" + m]).filter((v) => v !== null && v !== undefined);
    return vals.length ? vals.reduce((a, b) => a + Number(b), 0) : null;
  };

  const xs = st.xiaohongshu || { metrics: {} };
  const xm = xs.metrics || {};
  const bs = st.bilibili || { metrics: {} };
  const bm = bs.metrics || {};
  const ds = st.douyin || { metrics: {} };

  const pill = (s, label) => s.logged_in
    ? `<span class="status-dot-pill ok"><i class="side-dot ok"></i>已连接</span>`
    : `<span class="status-dot-pill ${s.last_sync ? "off" : "warn"}"><i class="side-dot off"></i>${s.last_sync ? "上次同步异常" : label}</span>`;

  const periodFootBtns = (p) => IS_READONLY ? "" :
    `<div class="p-links" style="margin-top:8px;">
      ${!xs.logged_in && p === "xiaohongshu" ? `<button class="btn btn-xs btn-outline" data-login="${p}">登录</button>` : ""}
      <button class="btn btn-xs btn-ghost" data-sync="${p}">同步此平台</button>
    </div>`;

  document.getElementById("platformCards").innerHTML = `
    <div class="card p-card xiaohongshu">
      <div class="p-banner">
        <div class="p-brand"><div class="p-logo xiaohongshu">薯</div><div><div class="p-brand-name">小红书</div><div class="p-brand-acc" title="${esc(xs.account_name || "")}">${esc(xs.account_name || "未连接")}</div></div></div>
        ${pill(xs, "未连接")}
      </div>
      <div class="p-body">
        <div class="hero-metrics">
          <div class="hero-box"><div class="hero-label">昨日新增点赞</div><div class="hero-val like-color">${fmtNum(xm.yesterday_like ?? yestRow.xiaohongshu_like)}</div></div>
          <div class="hero-box"><div class="hero-label">昨日新增评论</div><div class="hero-val comment-color">${fmtNum(xm.yesterday_comment ?? yestRow.xiaohongshu_comment)}</div></div>
        </div>
        <div class="sub-metrics">
          <div class="sub-item"><div class="k">近${N}日点赞</div><div class="v">${fmtNum(sumP("xiaohongshu", "like"))}</div></div>
          <div class="sub-item"><div class="k">近${N}日评论</div><div class="v">${fmtNum(sumP("xiaohongshu", "comment"))}</div></div>
          <div class="sub-item"><div class="k">收录笔记</div><div class="v">${fmtNum(wt.xiaohongshu?.works_count || 0)}</div></div>
          <div class="sub-item"><div class="k">笔记总赞</div><div class="v">${fmtNum(wt.xiaohongshu?.likes)}</div></div>
          <div class="sub-item"><div class="k">笔记总评</div><div class="v">${fmtNum(wt.xiaohongshu?.comments)}</div></div>
          <div class="sub-item"><div class="k">近7日赞环比</div><div class="v">${xm.like_7d_rate !== undefined ? xm.like_7d_rate + "%" : "—"}</div></div>
        </div>
        <div class="p-foot">
          <span>上次同步 ${shortTime(xs.last_sync)}</span>
          <div class="p-links">
            <button class="link-btn" data-go-works="xiaohongshu">作品 →</button>
            <button class="link-btn" data-go-comments="xiaohongshu">评论 →</button>
          </div>
        </div>
        ${!IS_READONLY && !xs.logged_in ? `<div style="margin-top:10px;display:flex;gap:6px;"><button class="btn btn-xs btn-outline" data-login="xiaohongshu">去登录小红书</button><button class="btn btn-xs btn-ghost" data-sync="xiaohongshu">重试同步</button></div>` : ""}
      </div>
    </div>

    <div class="card p-card bilibili">
      <div class="p-banner">
        <div class="p-brand"><div class="p-logo bilibili">B</div><div><div class="p-brand-name">哔哩哔哩 B站</div><div class="p-brand-acc" title="${esc(bs.account_name || "")}">${esc(bs.account_name || "未连接")}</div></div></div>
        ${pill(bs, "未连接")}
      </div>
      <div class="p-body">
        <div class="hero-metrics">
          <div class="hero-box"><div class="hero-label">累计总点赞（全稿件）</div><div class="hero-val like-color">${fmtNum(wt.bilibili?.likes)}</div></div>
          <div class="hero-box"><div class="hero-label">累计总评论（全稿件）</div><div class="hero-val comment-color">${fmtNum(wt.bilibili?.comments)}</div></div>
        </div>
        <div class="sub-metrics">
          <div class="sub-item"><div class="k">近30天点赞</div><div class="v">${fmtNum(bm.m30_like)}</div></div>
          <div class="sub-item"><div class="k">近30天评论</div><div class="v">${fmtNum(bm.m30_reply)}</div></div>
          <div class="sub-item"><div class="k">近30天播放</div><div class="v">${fmtNum(bm.m30_play)}</div></div>
          <div class="sub-item"><div class="k">今日新增赞*</div><div class="v">${fmtNum(todayRow.bilibili_like)}</div></div>
          <div class="sub-item"><div class="k">今日新增评*</div><div class="v">${fmtNum(todayRow.bilibili_comment)}</div></div>
          <div class="sub-item"><div class="k">公开稿件</div><div class="v">${fmtNum(wt.bilibili?.works_count || 0)}</div></div>
        </div>
        <div class="p-foot">
          <span title="今日新增由每日快照差值计算">*快照差值 · ${shortTime(bs.last_sync)}</span>
          <div class="p-links">
            <button class="link-btn" data-go-works="bilibili">作品 →</button>
            <button class="link-btn" data-go-comments="bilibili">评论 →</button>
          </div>
        </div>
        ${!IS_READONLY && !bs.logged_in ? `<div style="margin-top:10px;display:flex;gap:6px;"><button class="btn btn-xs btn-outline" data-login="bilibili">去登录B站</button><button class="btn btn-xs btn-ghost" data-sync="bilibili">重试同步</button></div>` : ""}
      </div>
    </div>

    <div class="card p-card douyin">
      <div class="p-banner">
        <div class="p-brand"><div class="p-logo douyin">抖</div><div><div class="p-brand-name">抖音</div><div class="p-brand-acc" title="${esc(ds.account_name || "")}">${esc(ds.account_name || "未连接")}</div></div></div>
        ${ds.logged_in ? pill(ds) : `<span class="status-dot-pill warn">● 未登录</span>`}
      </div>
      <div class="p-body">
        ${ds.logged_in ? `
        <div class="hero-metrics">
          <div class="hero-box"><div class="hero-label">累计总点赞</div><div class="hero-val like-color">${fmtNum(wt.douyin?.likes)}</div></div>
          <div class="hero-box"><div class="hero-label">累计总评论</div><div class="hero-val comment-color">${fmtNum(wt.douyin?.comments)}</div></div>
        </div>
        <div class="sub-metrics">
          <div class="sub-item"><div class="k">收录作品</div><div class="v">${fmtNum(wt.douyin?.works_count || 0)}</div></div>
          <div class="sub-item"><div class="k">总播放/浏览</div><div class="v">${fmtNum(wt.douyin?.views)}</div></div>
          <div class="sub-item"><div class="k">总收藏</div><div class="v">${fmtNum(wt.douyin?.collects)}</div></div>
          <div class="sub-item"><div class="k">今日新增赞*</div><div class="v">${fmtNum(todayRow.douyin_like)}</div></div>
          <div class="sub-item"><div class="k">今日新增评*</div><div class="v">${fmtNum(todayRow.douyin_comment)}</div></div>
          <div class="sub-item"><div class="k">已录评论</div><div class="v">${d.comment_stats?.douyin?.total ?? 0}</div></div>
        </div>` : `
        <div class="login-box">
          <h4>需要登录抖音创作者中心</h4>
          <p>抖音数据需通过浏览器登录后读取。<br>点击打开扫码页，用抖音 App 扫码后回来点同步。</p>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            <button class="btn btn-xs btn-outline" data-login="douyin">打开抖音扫码页</button>
            ${IS_READONLY ? "" : `<button class="btn btn-xs btn-primary" data-sync="douyin">我已登录，立即同步</button>`}
          </div>
        </div>`}
        <div class="p-foot">
          <span>${ds.logged_in ? "上次同步 " + shortTime(ds.last_sync) : "扫码登录后自动读取"}</span>
          <div class="p-links">
            <button class="link-btn" data-go-works="douyin">作品 →</button>
            <button class="link-btn" data-go-comments="douyin">评论 →</button>
          </div>
        </div>
      </div>
    </div>
  `;

  bindCardActions(document.getElementById("platformCards"));
}

function renderAccountCards() {
  const d = state.data;
  if (!d) return;
  const st = d.platforms || {};
  const wt = d.work_totals || {};
  const box = document.getElementById("accountCards");
  const meta = {
    xiaohongshu: { title: "小红书创作者中心", cls: "xiaohongshu", logo: "薯", loginUrl: "https://creator.xiaohongshu.com/" },
    bilibili: { title: "B站创作中心", cls: "bilibili", logo: "B", loginUrl: "https://member.bilibili.com/" },
    douyin: { title: "抖音创作者中心", cls: "douyin", logo: "抖", loginUrl: "https://creator.douyin.com/" },
  };
  box.innerHTML = ["xiaohongshu", "bilibili", "douyin"].map((p) => {
    const m = meta[p];
    const s = st[p] || { metrics: {} };
    const w = wt[p] || {};
    return `<div class="card acct-card">
      <div class="acct-head">
        <div class="p-logo ${m.cls}">${m.logo}</div>
        <div>
          <div class="acct-title">${m.title}</div>
          <div class="acct-sub">当前账号：${esc(s.account_name || "未识别")} · ${s.logged_in ? '<span style="color:var(--green)">已连接</span>' : '<span style="color:var(--amber)">未登录 / 待验证</span>'}</div>
        </div>
      </div>
      <div class="kv-list">
        <div class="kv-row"><span class="k">收录作品数</span><span class="v">${fmtExact(w.works_count || 0)}</span></div>
        <div class="kv-row"><span class="k">收录作品累计点赞</span><span class="v">${fmtExact(w.likes || 0)}</span></div>
        <div class="kv-row"><span class="k">收录作品累计评论</span><span class="v">${fmtExact(w.comments || 0)}</span></div>
        <div class="kv-row"><span class="k">已录评论正文</span><span class="v">${d.comment_stats?.[p]?.total || 0} 条</span></div>
        <div class="kv-row"><span class="k">上次成功同步</span><span class="v">${shortTime(s.last_sync)}</span></div>
        <div class="kv-row"><span class="k">最近状态</span><span class="v" style="font-weight:400;font-size:11.5px;" title="${esc(s.status_msg || "")}">${esc((s.status_msg || "—").slice(0, 32))}</span></div>
      </div>
      ${IS_READONLY ? "" : `<div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-primary" style="flex:1" data-sync="${p}">立即同步此平台</button>
        <button class="btn btn-ghost" data-login="${p}">扫码登录/换号</button>
      </div>`}
    </div>`;
  }).join("");
  bindCardActions(box);
}

function bindCardActions(root) {
  root.querySelectorAll("[data-sync]").forEach((b) => {
    b.onclick = () => startSync(b.getAttribute("data-sync"));
  });
  root.querySelectorAll("[data-login]").forEach((b) => {
    b.onclick = async () => {
      const p = b.getAttribute("data-login");
      const r = await apiPost("/api/login", { platform: p });
      toast(r.data.message || "已在 Chrome 打开登录页");
    };
  });
  root.querySelectorAll("[data-go-works]").forEach((b) => {
    b.onclick = () => {
      const p = b.getAttribute("data-go-works");
      setSegActive("workPlatformSeg", p);
      state.workPlatform = p; state.workPage = 1;
      renderWorks();
      switchView("works");
    };
  });
  root.querySelectorAll("[data-go-comments]").forEach((b) => {
    b.onclick = () => {
      const p = b.getAttribute("data-go-comments");
      setSegActive("commentPlatformSeg", p);
      state.commentPlatform = p;
      renderComments();
      switchView("comments");
    };
  });
}

// ---------------- Works (table + grid, sortable headers, data bars) ----------------

function getFilteredSortedWorks() {
  const d = state.data;
  if (!d) return [];
  let list = (d.works || []).filter((w) => state.workPlatform === "all" || w.platform === state.workPlatform);
  const kw = state.workSearch.trim().toLowerCase();
  if (kw) list = list.filter((w) => (w.title || "").toLowerCase().includes(kw));

  const dir = state.workOrder === "asc" ? 1 : -1;
  list.sort((a, b) => {
    let va = 0, vb = 0;
    if (state.workSort === "likes") { va = a.likes || 0; vb = b.likes || 0; }
    else if (state.workSort === "comments") { va = a.comments || 0; vb = b.comments || 0; }
    else if (state.workSort === "views") { va = a.views || 0; vb = b.views || 0; }
    else if (state.workSort === "collects") { va = a.collects || 0; vb = b.collects || 0; }
    else { va = a.publish_ts || 0; vb = b.publish_ts || 0; }
    if (va !== vb) return (va - vb) * dir;
    return (b.likes || 0) - (a.likes || 0);
  });
  return list;
}

function syncSortArrows() {
  ["likes", "comments", "collects"].forEach((k) => {
    const el = document.getElementById("arrow-" + k);
    if (!el) return;
    el.textContent = state.workSort === k ? (state.workOrder === "asc" ? "↑" : "↓") : "↕";
    el.style.opacity = state.workSort === k ? "1" : "0.3";
  });
}

function renderWorks() {
  const d = state.data;
  if (!d) return;
  syncSortArrows();
  const list = getFilteredSortedWorks();
  const totalPages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  if (state.workPage > totalPages) state.workPage = totalPages;
  const start = (state.workPage - 1) * PAGE_SIZE;
  const pageItems = list.slice(start, start + PAGE_SIZE);

  const totL = list.reduce((a, w) => a + (w.likes || 0), 0);
  const totC = list.reduce((a, w) => a + (w.comments || 0), 0);
  document.getElementById("worksSummary").textContent = `共 ${list.length} 篇作品 · 当前筛选累计 ${fmtExact(totL)} 赞 / ${fmtExact(totC)} 评论 · 点击标题跳转原作品`;

  const isMetricSort = state.workSort !== "new";
  const maxL = Math.max(1, ...pageItems.map((w) => w.likes || 0));
  const maxC = Math.max(1, ...pageItems.map((w) => w.comments || 0));
  const maxCol = Math.max(1, ...pageItems.map((w) => w.collects || 0));

  const metricCell = (v, max, color) =>
    `<div class="metric-bar-cell"><span class="metric-num">${fmtNum(v)}</span><div class="metric-bar"><i style="width:${Math.min(100, Math.round((v / max) * 100))}%;background:${color}"></i></div></div>`;

  const rankHtml = (idx) => isMetricSort ? `<span class="rank-badge r${start + idx + 1 <= 3 ? start + idx + 1 : ""}">${start + idx + 1}</span>` : "";

  document.getElementById("worksTbody").innerHTML = pageItems.length ? pageItems.map((w, idx) => {
    const coverHtml = w.cover
      ? `<img class="w-cover" src="${esc(w.cover)}" referrerpolicy="no-referrer" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'" /><div class="w-cover-fallback" style="display:none">${esc(PLATFORM_NAMES[w.platform][0])}</div>`
      : `<div class="w-cover-fallback">${esc(PLATFORM_NAMES[w.platform][0])}</div>`;
    return `<tr>
      <td>
        <div class="w-cell">
          ${coverHtml}
          <div class="w-meta">
            <a class="w-title" href="${esc(w.url)}" target="_blank" rel="noopener" title="${esc(w.title)}">${rankHtml(idx)}${esc(w.title)}</a>
            <div class="w-sub">
              <span class="tag-mini ${w.platform}">${PLATFORM_NAMES[w.platform]}</span>
              <span>${esc((w.publish_time || "").slice(0, 10))}</span>
              <span>播/览 ${fmtNum(w.views)}</span>
            </div>
          </div>
        </div>
      </td>
      <td class="num">${metricCell(w.likes, maxL, "var(--like)")}</td>
      <td class="num">${metricCell(w.comments, maxC, "var(--comment)")}</td>
      <td class="num hide-sm">${metricCell(w.collects, maxCol, "#10b981")}</td>
      <td class="num hide-sm">
        ${w.fetched_comments ? `<button class="link-btn" data-view-work-c="${esc(w.title)}">看已录评论(${w.fetched_comments})</button>` : `<a class="link-btn" style="text-decoration:none" href="${esc(w.url)}" target="_blank" rel="noopener">原作品 ↗</a>`}
      </td>
    </tr>`;
  }).join("") : `<tr><td colspan="5"><div class="empty-state">暂无匹配的作品，点击右上角「一键同步」拉取数据</div></td></tr>`;

  document.getElementById("worksGridContainer").innerHTML = pageItems.length ? pageItems.map((w) => {
    const coverInner = w.cover
      ? `<img src="${esc(w.cover)}" referrerpolicy="no-referrer" style="object-position:center 20%" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'" /><div class="wg-cover-fb" style="display:none">${esc(PLATFORM_NAMES[w.platform])}</div>`
      : `<div class="wg-cover-fb">${esc(PLATFORM_NAMES[w.platform])}</div>`;
    return `<div class="wg-card">
      <a class="wg-cover-wrap" href="${esc(w.url)}" target="_blank" rel="noopener" style="display:block">
        ${coverInner}
        <span class="wg-tag ${w.platform}">${PLATFORM_NAMES[w.platform]}</span>
        <span class="wg-views">▶ ${fmtNum(w.views)}</span>
      </a>
      <div class="wg-body">
        <a class="wg-title" href="${esc(w.url)}" target="_blank" rel="noopener">${esc(w.title)}</a>
        <div class="wg-stats">
          <span class="l">♥ ${fmtNum(w.likes)}</span>
          <span class="c">评 ${fmtNum(w.comments)}</span>
          <span class="muted" style="font-weight:500">藏 ${fmtNum(w.collects)}</span>
        </div>
        <div class="wg-foot">
          <span>${esc((w.publish_time || "").slice(0, 10))}</span>
          ${w.fetched_comments ? `<button class="link-btn" style="font-size:11px;padding:0" data-view-work-c="${esc(w.title)}">看评论(${w.fetched_comments})</button>` : ""}
        </div>
      </div>
    </div>`;
  }).join("") : `<div class="empty-state">暂无匹配的作品</div>`;

  document.getElementById("worksTableContainer").classList.toggle("hidden", state.workMode !== "table");
  document.getElementById("worksGridContainer").classList.toggle("hidden", state.workMode !== "grid");

  const bindWorkCommentLinks = (root) => {
    root.querySelectorAll("[data-view-work-c]").forEach((b) => {
      b.onclick = () => {
        const t = b.getAttribute("data-view-work-c");
        const p = state.workPlatform;
        if (p !== "all") { setSegActive("commentPlatformSeg", p); state.commentPlatform = p; }
        state.commentSearch = t;
        document.getElementById("commentSearch").value = t;
        renderComments();
        switchView("comments");
      };
    });
  };
  bindWorkCommentLinks(document.getElementById("worksTableContainer"));
  bindWorkCommentLinks(document.getElementById("worksGridContainer"));

  const pager = document.getElementById("worksPager");
  pager.innerHTML = `<span>第 ${state.workPage} / ${totalPages} 页</span><div class="btns">
    <button class="btn btn-xs btn-ghost" id="wPrev" ${state.workPage <= 1 ? "disabled" : ""}>上一页</button>
    <button class="btn btn-xs btn-ghost" id="wNext" ${state.workPage >= totalPages ? "disabled" : ""}>下一页</button>
  </div>`;
  document.getElementById("wPrev").onclick = () => { state.workPage--; renderWorks(); };
  document.getElementById("wNext").onclick = () => { state.workPage++; renderWorks(); };
}

// ---------------- Comments Feed ----------------

function renderComments() {
  const d = state.data;
  if (!d) return;
  const isUnreplied = (c) => c.platform === "xiaohongshu" && !c.replied && !c.is_author;
  const kw = state.commentSearch.trim().toLowerCase();

  let list = (d.comments || []).filter((c) => {
    if (state.commentPlatform !== "all" && c.platform !== state.commentPlatform) return false;
    if (state.commentStatus === "unreplied" && !isUnreplied(c)) return false;
    if (state.commentStatus === "replied" && !(c.replied || c.is_author)) return false;
    if (kw && !((c.content || "").toLowerCase().includes(kw) || (c.work_title || "").toLowerCase().includes(kw))) return false;
    return true;
  });

  list.sort((a, b) => state.commentSort === "likes"
    ? (b.like_count || 0) - (a.like_count || 0) || (b.create_time || 0) - (a.create_time || 0)
    : (b.create_time || 0) - (a.create_time || 0));

  document.getElementById("commentSummary").textContent =
    `显示 ${list.length} 条评论 · 当前已收录评论正文中，标记未回复 ${(d.comment_stats?.xiaohongshu?.unreplied) ?? 0} 条（未回复识别仅针对已抓取楼中楼信息的小红书评论）`;

  const box = document.getElementById("commentList");
  if (!list.length) {
    box.innerHTML = `<div class="empty-state">暂无符合条件的评论。<br>可点「补抓更多评论」抓取更多作品评论正文，或清除筛选条件。</div>`;
    return;
  }

  box.innerHTML = list.map((c) => {
    const initial = esc((c.author || "用").slice(0, 1));
    const av = c.avatar
      ? `<img class="c-avatar" src="${esc(c.avatar)}" referrerpolicy="no-referrer" onerror="this.outerHTML='<div class=&quot;c-avatar&quot;>${initial}</div>'" />`
      : `<div class="c-avatar">${initial}</div>`;
    const replyBadge = c.is_author
      ? `<span class="reply-badge yes">作者本人</span>`
      : (c.platform === "xiaohongshu"
          ? (c.replied ? `<span class="reply-badge yes">已回复</span>` : `<span class="reply-badge no">未回复</span>`)
          : "");
    const inner = c.work_title ? esc(c.work_title) : "查看原作品";
    const footLeft = c.url
      ? `<a class="c-work-link" href="${esc(c.url)}" target="_blank" rel="noopener" title="${esc(c.work_title)}">${inner} ↗</a>`
      : `<span class="c-work-link" title="${esc(c.work_title)}">${inner}</span>`;
    return `<div class="c-item ${isUnreplied(c) ? "unreplied-highlight" : ""}">
      <div class="c-top">
        ${av}
        <span class="c-author">${esc(c.author)}</span>
        <span class="tag-mini ${c.platform}">${PLATFORM_NAMES[c.platform]}</span>
        ${replyBadge}
        <span class="c-time" title="${esc(c.create_date || "")}">${esc(relTime(c.create_date))}</span>
      </div>
      <div class="c-content">${esc(c.content)}</div>
      <div class="c-foot">
        <div style="min-width:0;display:flex;align-items:center;gap:8px;flex:1;overflow:hidden;">
          ${footLeft}
          <button class="link-btn" style="font-size:11px;padding:0;flex-shrink:0" data-filter-work="${esc(c.work_title || "")}">只看此作品</button>
        </div>
        <span class="c-likes">${HEART_SVG} ${c.like_count || 0}</span>
      </div>
    </div>`;
  }).join("");

  box.querySelectorAll("[data-filter-work]").forEach((b) => {
    b.onclick = () => {
      const t = b.getAttribute("data-filter-work");
      state.commentSearch = t;
      document.getElementById("commentSearch").value = t;
      renderComments();
    };
  });
}

// ---------------- Sync & Status ----------------

async function startSync(platform) {
  const r = await apiPost("/api/sync", { platform });
  if (r.status === 409) { toast("已有同步任务正在进行中"); beginPollingStatus(); return; }
  if (!r.data.ok) { toast(r.data.message || "启动同步失败"); return; }
  toast("已开始同步，数据会自动更新到工作台");
  document.getElementById("syncBanner").classList.remove("hidden");
  beginPollingStatus();
}

async function beginPollingStatus() {
  if (state.polling) return;
  const timer = async () => {
    try {
      const st = await apiGet("/api/sync/status");
      renderSyncStatus(st);
      if (st.running) {
        await refreshDataOnly();
      } else {
        clearInterval(state.polling);
        state.polling = null;
        await loadDashboard();
        if (st.results && st.results.length) {
          const summary = st.results.map((r) => `${PLATFORM_NAMES[r.platform] || r.platform}:${r.ok ? "✓" : "✗"}`).join("  ");
          toast("同步结束 " + summary);
        }
      }
    } catch (e) { console.error(e); }
  };
  await timer();
  state.polling = setInterval(timer, 2000);
}

async function refreshDataOnly() {
  state.data = await apiGet("/api/dashboard?days=60");
  renderAll();
}

function renderSyncStatus(st) {
  const running = !!st.running;
  if (document.getElementById("btnSyncAll")) {
    document.getElementById("btnSyncAll").disabled = running;
    document.getElementById("syncSpinner").classList.toggle("show", running);
    document.getElementById("btnSyncAllText").textContent = running ? "正在同步..." : "一键同步";
  }
  document.getElementById("topProgress").classList.toggle("hidden", !running);
  const banner = document.getElementById("syncBanner");
  if (running) {
    banner.classList.remove("hidden");
    const lastLog = st.logs && st.logs.length ? st.logs[st.logs.length - 1] : "正在连接平台...";
    document.getElementById("syncBannerText").textContent = lastLog;
    document.getElementById("syncLogs").textContent = (st.logs || []).join("\n");
    const lg = document.getElementById("syncLogs");
    lg.scrollTop = lg.scrollHeight;
  } else if (st.finished_at && st.logs && st.logs.length) {
    document.getElementById("syncBannerText").textContent = `上次同步完成于 ${st.finished_at.slice(11)}（点「查看日志」看详情）`;
  }
}

// ---------------- Doctor & Settings ----------------

async function loadDoctor() {
  const box = document.getElementById("doctorBody");
  box.innerHTML = '<p class="muted">正在检测...</p>';
  try {
    const r = await apiGet("/api/doctor");
    const wbOk = r.webbridge && r.webbridge.ok;
    let html = `
      <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;">
        <div style="font-weight:600;margin-bottom:4px;">${wbOk ? "✓" : "⚠"} Kimi WebBridge 浏览器桥</div>
        <div class="small muted">${esc((r.webbridge && r.webbridge.message) || "")}</div>
      </div>
      <p class="small muted">本工作台通过 WebBridge 读取你本机 Chrome 的登录态。请确保用同一个 Chrome 登录你自己的抖音 / 小红书 / B站账号。</p>`;
    for (const p of ["douyin", "xiaohongshu", "bilibili"]) {
      const info = (r.platforms && r.platforms[p]) || {};
      const ok = info.cookie_logged_in || info.synced_logged_in;
      html += `
        <div style="border:1px solid var(--border);border-radius:10px;padding:12px 14px;display:flex;justify-content:space-between;align-items:center;gap:10px;">
          <div>
            <div style="font-weight:600;">${ok ? "✓" : "○"} ${esc(info.name || p)}</div>
            <div class="small muted">${ok ? ("已检测到登录状态" + (info.account_name ? "（" + esc(info.account_name) + "）" : "")) : "未检测到登录 Cookie，请在 Chrome 扫码登录"}</div>
          </div>
          <button class="btn btn-xs ${ok ? "btn-ghost" : "btn-primary"}" data-doc-login="${p}">${ok ? "重新登录" : "去登录"}</button>
        </div>`;
    }
    box.innerHTML = html;
    box.querySelectorAll("[data-doc-login]").forEach((b) => {
      b.onclick = async () => {
        await apiPost("/api/login", { platform: b.getAttribute("data-doc-login") });
        toast("已在 Chrome 打开登录页，完成扫码后点「重新检测」");
        setTimeout(loadDoctor, 5000);
      };
    });
  } catch (e) {
    box.innerHTML = '<p class="muted">检测失败：' + esc(String(e)) + '</p>';
  }
}

// ---------------- Helpers & Events ----------------

function bindSeg(id, cb) {
  const el = document.getElementById(id);
  if (!el) return;
  el.querySelectorAll("button").forEach((b) => {
    b.addEventListener("click", () => {
      setSegActive(id, b.getAttribute("data-val"));
      cb(b.getAttribute("data-val"));
    });
  });
}

function setSegActive(id, val) {
  const el = document.getElementById(id);
  if (!el) return;
  el.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x.getAttribute("data-val") === val));
}

function initEvents() {
  document.querySelectorAll(".nav-item").forEach((b) => {
    b.addEventListener("click", () => switchView(b.getAttribute("data-view")));
  });
  document.getElementById("btnMobileMenu").onclick = () => document.getElementById("sidebar").classList.toggle("open");
  document.getElementById("btnThemeSide").onclick = () => applyTheme(state.theme === "dark" ? "light" : "dark");
  document.getElementById("btnThemeTop").onclick = () => applyTheme(state.theme === "dark" ? "light" : "dark");

  bindSeg("globalPlatformSeg", (v) => { state.globalPlatform = v; renderKpis(); renderChart(); renderPlatformCards(); });
  bindSeg("chartMetricSeg", (v) => { state.chartMetric = v; renderChart(); });
  bindSeg("chartTypeSeg", (v) => { state.chartType = v; renderChart(); });

  document.querySelectorAll("#legendBar .legend-chip").forEach((el) => {
    el.addEventListener("click", () => {
      const m = el.getAttribute("data-metric");
      if (state.chartMetric === "both") state.chartMetric = m === "like" ? "comment" : "like";
      else if (state.chartMetric === m) state.chartMetric = "both";
      else state.chartMetric = m;
      setSegActive("chartMetricSeg", state.chartMetric);
      renderChart();
    });
  });

  document.getElementById("globalDays").addEventListener("change", (e) => {
    state.days = Number(e.target.value) || 30;
    renderKpis(); renderChart(); renderShare(); renderPlatformCards();
  });

  bindSeg("workPlatformSeg", (v) => { state.workPlatform = v; state.workPage = 1; renderWorks(); });
  bindSeg("workModeSeg", (v) => { state.workMode = v; renderWorks(); });
  document.getElementById("workSort").addEventListener("change", (e) => {
    state.workSort = e.target.value; state.workOrder = "desc"; state.workPage = 1; renderWorks();
  });
  document.getElementById("workSearch").addEventListener("input", (e) => { state.workSearch = e.target.value; state.workPage = 1; renderWorks(); });

  document.querySelectorAll("#worksTable th.sortable").forEach((th) => {
    th.addEventListener("click", () => {
      const k = th.getAttribute("data-sort");
      if (state.workSort === k) state.workOrder = state.workOrder === "desc" ? "asc" : "desc";
      else { state.workSort = k; state.workOrder = "desc"; }
      document.getElementById("workSort").value = state.workSort;
      state.workPage = 1;
      renderWorks();
    });
  });

  bindSeg("commentPlatformSeg", (v) => { state.commentPlatform = v; renderComments(); });
  bindSeg("commentStatusSeg", (v) => { state.commentStatus = v; renderComments(); });
  document.getElementById("commentSearch").addEventListener("input", (e) => { state.commentSearch = e.target.value; renderComments(); });
  document.getElementById("commentSort").addEventListener("change", (e) => { state.commentSort = e.target.value; renderComments(); });

  document.getElementById("btnSyncAll").addEventListener("click", () => startSync("all"));
  document.getElementById("btnFetchMoreComments").addEventListener("click", async () => {
    const r = await apiPost("/api/comments/fetch_more", { count: 25 });
    if (r.status === 409) { toast("已有同步任务正在运行"); beginPollingStatus(); return; }
    if (r.data.ok) { toast("开始补抓更多小红书评论正文"); document.getElementById("syncBanner").classList.remove("hidden"); beginPollingStatus(); }
    else toast(r.data.message || "启动失败");
  });
  document.getElementById("btnToggleLogs").addEventListener("click", () => document.getElementById("syncLogs").classList.toggle("hidden"));

  document.getElementById("btnSettings").onclick = () => {
    const s = (state.data && state.data.settings) || {};
    document.getElementById("setAutoSync").checked = s.auto_sync_enabled !== "0";
    document.getElementById("setAutoTime").value = s.auto_sync_time || "09:00";
    document.getElementById("setXhsPages").value = s.xhs_max_pages || "35";
    document.getElementById("setAutoFetchC").checked = s.auto_fetch_comments !== "0";
    document.getElementById("setCommentCount").value = s.comment_notes_count || "8";
    document.getElementById("settingsModal").classList.remove("hidden");
  };
  document.getElementById("btnSaveSettings").onclick = async () => {
    const body = {
      auto_sync_enabled: document.getElementById("setAutoSync").checked ? "1" : "0",
      auto_sync_time: document.getElementById("setAutoTime").value || "09:00",
      xhs_max_pages: document.getElementById("setXhsPages").value || "35",
      auto_fetch_comments: document.getElementById("setAutoFetchC").checked ? "1" : "0",
      comment_notes_count: document.getElementById("setCommentCount").value || "8",
    };
    const r = await apiPost("/api/settings", body);
    if (r.data.ok) { toast("设置已保存"); document.getElementById("settingsModal").classList.add("hidden"); loadDashboard(); }
    else toast("保存失败");
  };

  document.getElementById("btnManual").onclick = () => {
    document.getElementById("manDate").value = (state.data && state.data.yesterday) || new Date().toISOString().slice(0, 10);
    document.getElementById("manualModal").classList.remove("hidden");
  };
  document.getElementById("btnSaveManual").onclick = async () => {
    const body = {
      platform: document.getElementById("manPlatform").value,
      date: document.getElementById("manDate").value,
      likes_inc: document.getElementById("manLikes").value,
      comments_inc: document.getElementById("manComments").value,
    };
    const r = await apiPost("/api/manual", body);
    if (r.data.ok) { toast(r.data.message); document.getElementById("manualModal").classList.add("hidden"); loadDashboard(); }
    else toast(r.data.message || "保存失败");
  };

  document.getElementById("btnDoctor").onclick = () => { document.getElementById("doctorModal").classList.remove("hidden"); loadDoctor(); };
  document.getElementById("btnDoctorReload").onclick = loadDoctor;

  document.querySelectorAll("[data-close]").forEach((b) => {
    b.onclick = () => document.getElementById(b.getAttribute("data-close")).classList.add("hidden");
  });
  document.querySelectorAll(".modal-mask").forEach((m) => {
    m.addEventListener("click", (e) => { if (e.target === m) m.classList.add("hidden"); });
  });
}

// ---------------- Boot ----------------

applyTheme(state.theme);
initEvents();

if (IS_READONLY) {
  ["btnSyncAll", "btnSettings", "btnDoctor", "btnFetchMoreComments", "btnManual", "btnExportCsv"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = "none";
  });
  const sub = document.querySelector(".brand-sub");
  if (sub) sub.textContent = "公网只读 · 自动更新";
  loadDashboard();
  setInterval(() => loadDashboard().catch(() => {}), 60000);
} else {
  loadDashboard().then(() => {
    switchView("overview");
    apiGet("/api/sync/status").then((st) => { if (st.running) { document.getElementById("syncBanner").classList.remove("hidden"); beginPollingStatus(); } });
  });
  setInterval(() => { if (!state.polling) refreshDataOnly().catch(() => {}); }, 30000);
}
