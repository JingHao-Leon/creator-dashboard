const PLATFORM_NAMES = { bilibili: "B站", xiaohongshu: "小红书", douyin: "抖音" };
const PAGE_SIZE = 15;
const IS_READONLY = !!window.READONLY_BOARD;

const state = {
  data: null,
  chartPlatform: "all",
  chartMetric: "both",
  workPlatform: "all",
  workSort: "new",
  workSearch: "",
  workPage: 1,
  commentPlatform: "all",
  onlyUnreplied: false,
  polling: null,
};

function fmtNum(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  n = Number(n);
  if (Math.abs(n) >= 10000) {
    const w = n / 10000;
    return (w >= 100 ? w.toFixed(0) : w.toFixed(1)) + "万";
  }
  return n.toLocaleString("zh-CN");
}

function fmtRate(r) {
  if (r === null || r === undefined) return "";
  const v = Number(r);
  if (v > 0) return `<span class="rate-up">+${v}%</span>`;
  if (v < 0) return `<span class="rate-down">${v}%</span>`;
  return `<span class="muted small"> 0%</span>`;
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shortTime(iso) {
  if (!iso) return "从未同步";
  return iso.slice(5, 16);
}

function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add("hidden"), 3200);
}

async function apiGet(url) {
  const r = await fetch(url);
  return r.json();
}

async function apiPost(url, body) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  return { status: r.status, data: await r.json() };
}

async function loadDashboard() {
  const daysRaw = document.getElementById("chartDays").value || "30";
  const data = IS_READONLY
    ? await apiGet(`./snapshot_${[7, 14, 30].includes(Number(daysRaw)) ? daysRaw : "30"}.json`)
    : await apiGet(`/api/dashboard?days=${daysRaw}`);
  state.data = data;
  renderPlatformCards();
  renderChart();
  renderWorks();
  renderComments();
  renderSyncButtonsFromStatus();
}

function getSeriesVal(item, platform, metric) {
  const suffix = metric === "like" ? "_like" : "_comment";
  if (platform === "all") {
    const vals = ["xiaohongshu", "bilibili", "douyin"]
      .map((p) => item[p + suffix])
      .filter((v) => v !== null && v !== undefined);
    if (!vals.length) return null;
    return vals.reduce((a, b) => a + Number(b), 0);
  }
  return item[platform + suffix];
}

function renderPlatformCards() {
  const d = state.data;
  if (!d) return;
  const wrap = document.getElementById("platformCards");
  const st = d.platforms || {};
  const wt = d.work_totals || {};
  const todayRow = (d.series || []).slice(-1)[0] || {};
  const yestRow = (d.series || []).slice(-2)[0] || {};

  // XHS card
  const xs = st.xiaohongshu || { metrics: {} };
  const xm = xs.metrics || {};
  const xYl = xm.yesterday_like !== undefined && xm.yesterday_like !== null ? xm.yesterday_like : (yestRow.xiaohongshu_like ?? null);
  const xYc = xm.yesterday_comment !== undefined && xm.yesterday_comment !== null ? xm.yesterday_comment : (yestRow.xiaohongshu_comment ?? null);

  // Bili card
  const bs = st.bilibili || { metrics: {} };
  const bm = bs.metrics || {};
  const btLike = wt.bilibili ? wt.bilibili.likes : null;
  const btCom = wt.bilibili ? wt.bilibili.comments : null;

  // Douyin card
  const ds = st.douyin || { metrics: {} };
  const dtLike = wt.douyin ? wt.douyin.likes : null;
  const dtCom = wt.douyin ? wt.douyin.comments : null;

  function statusPill(s, isDouyin) {
    if (isDouyin && !s.logged_in) return `<span class="status-pill warn">未登录</span>`;
    if (s.logged_in) return `<span class="status-pill ok">已连接</span>`;
    return `<span class="status-pill off">待同步</span>`;
  }

  const douyinBody = ds.logged_in
    ? `
      <div class="hero-metrics">
        <div class="hero-box"><div class="hero-label">收录作品总点赞</div><div class="hero-val like-color">${fmtNum(dtLike)}</div></div>
        <div class="hero-box"><div class="hero-label">收录作品总评论</div><div class="hero-val comment-color">${fmtNum(dtCom)}</div></div>
      </div>
      <div class="sub-metrics">
        <div class="sub-item"><div class="k">收录作品数</div><div class="v">${fmtNum(wt.douyin?.works_count || 0)}</div></div>
        <div class="sub-item"><div class="k">今日新增赞</div><div class="v">${fmtNum(todayRow.douyin_like)}</div></div>
        <div class="sub-item"><div class="k">今日新增评</div><div class="v">${fmtNum(todayRow.douyin_comment)}</div></div>
      </div>`
    : `
      <div class="login-box">
        <h4>需要登录抖音创作者中心</h4>
        <p>抖音数据需在浏览器扫码登录后读取。<br>点下方按钮跳转扫码页，登录成功后点「我已登录，立即同步」。</p>
        <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
          <button class="btn btn-outline btn-xs" data-login="douyin">打开抖音扫码页</button>
          <button class="btn btn-primary btn-xs" data-sync="douyin">我已登录，立即同步</button>
        </div>
      </div>`;

  wrap.innerHTML = `
    <div class="card p-card" data-pcard="xiaohongshu">
      <div class="p-head">
        <div class="p-title"><span class="p-badge xiaohongshu">小红书</span><span class="p-name">${esc(xs.account_name || "创作者中心")}</span></div>
        ${statusPill(xs)}
      </div>
      <div class="hero-metrics">
        <div class="hero-box">
          <div class="hero-label">昨日新增点赞</div>
          <div class="hero-val like-color">${fmtNum(xYl)}</div>
        </div>
        <div class="hero-box">
          <div class="hero-label">昨日新增评论</div>
          <div class="hero-val comment-color">${fmtNum(xYc)}</div>
        </div>
      </div>
      <div class="sub-metrics">
        <div class="sub-item"><div class="k">近7日点赞</div><div class="v">${fmtNum(xm.like_7d)}${fmtRate(xm.like_7d_rate)}</div></div>
        <div class="sub-item"><div class="k">近7日评论</div><div class="v">${fmtNum(xm.comment_7d)}${fmtRate(xm.comment_7d_rate)}</div></div>
        <div class="sub-item"><div class="k">近30日点赞</div><div class="v">${fmtNum(xm.like_30d)}${fmtRate(xm.like_30d_rate)}</div></div>
        <div class="sub-item"><div class="k">近30日评论</div><div class="v">${fmtNum(xm.comment_30d)}${fmtRate(xm.comment_30d_rate)}</div></div>
        <div class="sub-item"><div class="k">收录笔记总赞</div><div class="v">${fmtNum(wt.xiaohongshu?.likes)}</div></div>
        <div class="sub-item"><div class="k">收录笔记总评</div><div class="v">${fmtNum(wt.xiaohongshu?.comments)}</div></div>
      </div>
      <div class="p-foot">
        <span>${fmtNum(wt.xiaohongshu?.works_count || 0)} 篇笔记 · 上次 ${shortTime(xs.last_sync)}</span>
        <div class="btns">${xs.logged_in ? "" : `<button class="btn btn-xs btn-outline" data-login="xiaohongshu">登录小红书</button>`}<button class="btn btn-xs btn-ghost" data-sync="xiaohongshu">同步小红书</button></div>
      </div>
    </div>

    <div class="card p-card" data-pcard="bilibili">
      <div class="p-head">
        <div class="p-title"><span class="p-badge bilibili">B站</span><span class="p-name">${esc(bs.account_name || "创作中心")}</span></div>
        ${statusPill(bs)}
      </div>
      <div class="hero-metrics">
        <div class="hero-box">
          <div class="hero-label">累计总点赞（全部稿件）</div>
          <div class="hero-val like-color">${fmtNum(bm.total_likes ?? btLike)}</div>
        </div>
        <div class="hero-box">
          <div class="hero-label">累计总评论（全部稿件）</div>
          <div class="hero-val comment-color">${fmtNum(bm.total_comments ?? btCom)}</div>
        </div>
      </div>
      <div class="sub-metrics">
        <div class="sub-item"><div class="k">近30天点赞</div><div class="v">${fmtNum(bm.m30_like)}</div></div>
        <div class="sub-item"><div class="k">近30天评论</div><div class="v">${fmtNum(bm.m30_reply)}</div></div>
        <div class="sub-item"><div class="k">近30天播放</div><div class="v">${fmtNum(bm.m30_play)}</div></div>
        <div class="sub-item"><div class="k">今日新增赞*</div><div class="v">${fmtNum(todayRow.bilibili_like)}</div></div>
        <div class="sub-item"><div class="k">今日新增评*</div><div class="v">${fmtNum(todayRow.bilibili_comment)}</div></div>
        <div class="sub-item"><div class="k">公开稿件数</div><div class="v">${fmtNum(wt.bilibili?.works_count || 0)}</div></div>
      </div>
      <div class="p-foot">
        <span title="B站今日新增由每日快照差值计算">*快照差值 · 上次 ${shortTime(bs.last_sync)}</span>
        <div class="btns">${bs.logged_in ? "" : `<button class="btn btn-xs btn-outline" data-login="bilibili">登录B站</button>`}<button class="btn btn-xs btn-ghost" data-sync="bilibili">同步B站</button></div>
      </div>
    </div>

    <div class="card p-card" data-pcard="douyin">
      <div class="p-head">
        <div class="p-title"><span class="p-badge douyin">抖音</span><span class="p-name">${esc(ds.account_name || "创作者中心")}</span></div>
        ${statusPill(ds, true)}
      </div>
      ${douyinBody}
      <div class="p-foot">
        <span title="${esc(ds.status_msg || "")}">${ds.logged_in ? shortTime(ds.last_sync) : "扫码登录后自动读取"}</span>
        <div class="btns">
          ${ds.logged_in ? `<button class="btn btn-xs btn-ghost" data-sync="douyin">同步抖音</button>` : `<button class="btn btn-xs btn-ghost" data-login="douyin">扫码登录</button>`}
        </div>
      </div>
    </div>
  `;

  if (IS_READONLY) {
    wrap.querySelectorAll("[data-sync],[data-login]").forEach((b) => { b.style.display = "none"; });
  }
  wrap.querySelectorAll("[data-sync]").forEach((b) =>
    b.addEventListener("click", (e) => { e.stopPropagation(); startSync(b.getAttribute("data-sync")); })
  );
  wrap.querySelectorAll("[data-login]").forEach((b) =>
    b.addEventListener("click", async (e) => {
      e.stopPropagation();
      const p = b.getAttribute("data-login");
      const r = await apiPost("/api/login", { platform: p });
      toast(r.data.message || "已在 Chrome 打开登录页");
    })
  );
}

function renderChart() {
  const d = state.data;
  if (!d) return;
  const series = d.series || [];
  const p = state.chartPlatform;
  const m = state.chartMetric;

  const ptsLike = [];
  const ptsComment = [];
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

  const W = 1000, H = 300, PL = 50, PR = 20, PT = 16, PB = 32;
  const iw = W - PL - PR, ih = H - PT - PB;
  const x = (i) => PL + (series.length <= 1 ? iw / 2 : (i / (series.length - 1)) * iw);
  const y = (v) => PT + ih - (v / niceMax) * ih;

  const svg = document.getElementById("trendChart");
  let out = `<defs>
    <linearGradient id="gLike" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ff4d6d" stop-opacity="0.18"/><stop offset="100%" stop-color="#ff4d6d" stop-opacity="0"/></linearGradient>
    <linearGradient id="gCom" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2b8af7" stop-opacity="0.18"/><stop offset="100%" stop-color="#2b8af7" stop-opacity="0"/></linearGradient>
  </defs>`;

  for (let g = 0; g <= 4; g++) {
    const val = (niceMax / 4) * g;
    const yy = y(val);
    out += `<line x1="${PL}" x2="${W - PR}" y1="${yy}" y2="${yy}" stroke="#eef1f6" stroke-width="1"/>`;
    out += `<text x="${PL - 8}" y="${yy + 4}" text-anchor="end" font-size="11" fill="#9aa2b1">${fmtNum(Math.round(val))}</text>`;
  }

  const tickEvery = Math.max(1, Math.ceil(series.length / 7));
  series.forEach((item, i) => {
    if (i % tickEvery === 0 || i === series.length - 1) {
      out += `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#9aa2b1">${item.date.slice(5)}</text>`;
    }
  });

  function drawLine(pts, color, gradId) {
    if (!pts.length) return "";
    const dAttr = pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
    let s = "";
    if (pts.length > 1) {
      const area = dAttr + ` L${x(pts[pts.length - 1].i).toFixed(1)},${y(0).toFixed(1)} L${x(pts[0].i).toFixed(1)},${y(0).toFixed(1)} Z`;
      s += `<path d="${area}" fill="url(#${gradId})"/>`;
    }
    s += `<path d="${dAttr}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`;
    if (pts.length === 1) s += `<circle cx="${x(pts[0].i)}" cy="${y(pts[0].v)}" r="4" fill="${color}"/>`;
    return s;
  }

  out += drawLine(ptsLike, "#ff4d6d", "gLike");
  out += drawLine(ptsComment, "#2b8af7", "gCom");
  out += `<line id="hoverV" x1="0" x2="0" y1="${PT}" y2="${H - PB}" stroke="#b8c2d8" stroke-dasharray="4 3" visibility="hidden"/>`;
  out += `<circle id="hDotLike" r="4.5" fill="#ff4d6d" stroke="#fff" stroke-width="2" visibility="hidden"/>`;
  out += `<circle id="hDotCom" r="4.5" fill="#2b8af7" stroke="#fff" stroke-width="2" visibility="hidden"/>`;
  out += `<rect id="hitArea" x="${PL}" y="${PT}" width="${iw}" height="${ih}" fill="transparent"/>`;
  svg.innerHTML = out;

  const tip = document.getElementById("chartTooltip");
  const hoverV = svg.querySelector("#hoverV");
  const hL = svg.querySelector("#hDotLike");
  const hC = svg.querySelector("#hDotCom");
  const hit = svg.querySelector("#hitArea");

  hit.addEventListener("mousemove", (ev) => {
    const rect = svg.getBoundingClientRect();
    const sx = ((ev.clientX - rect.left) / rect.width) * W;
    let idx = Math.round(((sx - PL) / iw) * (series.length - 1));
    idx = Math.max(0, Math.min(series.length - 1, idx));
    const item = series[idx];
    hoverV.setAttribute("x1", x(idx)); hoverV.setAttribute("x2", x(idx));
    hoverV.setAttribute("visibility", "visible");
    const lv = getSeriesVal(item, p, "like");
    const cv = getSeriesVal(item, p, "comment");
    if (lv !== null && m !== "comment") { hL.setAttribute("cx", x(idx)); hL.setAttribute("cy", y(lv)); hL.setAttribute("visibility", "visible"); } else hL.setAttribute("visibility", "hidden");
    if (cv !== null && m !== "like") { hC.setAttribute("cx", x(idx)); hC.setAttribute("cy", y(cv)); hC.setAttribute("visibility", "visible"); } else hC.setAttribute("visibility", "hidden");

    let html = `<div class="tt-date">${item.date}</div>`;
    if (p === "all") {
      for (const pp of ["xiaohongshu", "bilibili", "douyin"]) {
        const a = item[pp + "_like"], b = item[pp + "_comment"];
        if (a === null && b === null) continue;
        html += `<div class="tt-row"><span>${PLATFORM_NAMES[pp]}</span><span>赞 ${a ?? "—"} / 评 ${b ?? "—"}</span></div>`;
      }
      html += `<div class="tt-row" style="border-top:1px solid #444;margin-top:4px;padding-top:4px;"><span>合计</span><span>赞 ${lv ?? "—"} / 评 ${cv ?? "—"}</span></div>`;
    } else {
      html += `<div class="tt-row"><span style="color:#ff8095">点赞</span><b>${lv ?? "—"}</b></div>`;
      html += `<div class="tt-row"><span style="color:#7bb6ff">评论</span><b>${cv ?? "—"}</b></div>`;
    }
    tip.innerHTML = html;
    tip.classList.remove("hidden");
    const wrapRect = document.getElementById("chartWrap").getBoundingClientRect();
    const px = (x(idx) / W) * wrapRect.width;
    tip.style.left = Math.min(wrapRect.width - 180, Math.max(0, px + 14)) + "px";
    tip.style.top = "30px";
  });
  hit.addEventListener("mouseleave", () => {
    tip.classList.add("hidden");
    hoverV.setAttribute("visibility", "hidden");
    hL.setAttribute("visibility", "hidden");
    hC.setAttribute("visibility", "hidden");
  });
}

function renderWorks() {
  const d = state.data;
  if (!d) return;
  let list = (d.works || []).filter((w) => state.workPlatform === "all" || w.platform === state.workPlatform);
  const kw = state.workSearch.trim().toLowerCase();
  if (kw) list = list.filter((w) => (w.title || "").toLowerCase().includes(kw));

  list.sort((a, b) => {
    if (state.workSort === "likes") return b.likes - a.likes;
    if (state.workSort === "comments") return b.comments - a.comments;
    if (state.workSort === "views") return b.views - a.views;
    return (b.publish_ts || 0) - (a.publish_ts || 0) || b.likes - a.likes;
  });

  const totalPages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  if (state.workPage > totalPages) state.workPage = totalPages;
  const start = (state.workPage - 1) * PAGE_SIZE;
  const pageItems = list.slice(start, start + PAGE_SIZE);

  document.getElementById("worksSummary").textContent = `共 ${list.length} 篇作品 · 点击标题可跳转原平台查看`;
  const tb = document.getElementById("worksTbody");
  if (!pageItems.length) {
    tb.innerHTML = `<tr><td colspan="4"><div class="empty-state">暂无匹配的作品，点击右上角「一键同步全部」拉取数据</div></td></tr>`;
  } else {
    tb.innerHTML = pageItems.map((w) => {
      const coverHtml = w.cover
        ? `<img class="w-cover" src="${esc(w.cover)}" referrerpolicy="no-referrer" loading="lazy" style="" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'" /><div class="w-cover-fallback" style="display:none">${esc(PLATFORM_NAMES[w.platform][0])}</div>`
        : `<div class="w-cover-fallback">${esc(PLATFORM_NAMES[w.platform][0])}</div>`;
      const stat3 = w.platform === "bilibili" ? `播 ${fmtNum(w.views)}` : `藏 ${fmtNum(w.collects)}`;
      return `<tr>
        <td>
          <div class="w-cell">
            ${coverHtml}
            <div class="w-meta">
              <a class="w-title" href="${esc(w.url)}" target="_blank" rel="noopener" title="${esc(w.title)}">${esc(w.title)}</a>
              <div class="w-sub">
                <span class="tag-mini ${w.platform}">${PLATFORM_NAMES[w.platform]}</span>
                <span>${esc((w.publish_time || "").slice(0, 10))}</span>
                ${w.fetched_comments ? `<span style="color:#3b6ef6">已录${w.fetched_comments}条评</span>` : ""}
              </div>
            </div>
          </div>
        </td>
        <td class="num" style="font-weight:600;color:#e63352">${fmtNum(w.likes)}</td>
        <td class="num" style="font-weight:600;color:#2274e0">${fmtNum(w.comments)}</td>
        <td class="num hide-sm muted">${stat3}</td>
      </tr>`;
    }).join("");
  }

  const pager = document.getElementById("worksPager");
  pager.innerHTML = `<span>第 ${state.workPage} / ${totalPages} 页</span><div class="btns">
    <button class="btn btn-xs btn-ghost" id="wPrev" ${state.workPage <= 1 ? "disabled" : ""}>上一页</button>
    <button class="btn btn-xs btn-ghost" id="wNext" ${state.workPage >= totalPages ? "disabled" : ""}>下一页</button>
  </div>`;
  document.getElementById("wPrev").onclick = () => { state.workPage--; renderWorks(); };
  document.getElementById("wNext").onclick = () => { state.workPage++; renderWorks(); };
}

function renderComments() {
  const d = state.data;
  if (!d) return;
  let list = (d.comments || []).filter((c) => {
    if (state.commentPlatform !== "all" && c.platform !== state.commentPlatform) return false;
    if (state.onlyUnreplied && (c.replied || c.is_author || c.platform !== "xiaohongshu")) return false;
    return true;
  });

  const cs = d.comment_stats || {};
  document.getElementById("commentSummary").textContent =
    `已收录评论 ${list.length} 条展示中 · 小红书未回复 ${cs.xiaohongshu?.unreplied ?? 0} / B站未回复 ${cs.bilibili?.unreplied ?? 0}`;

  const box = document.getElementById("commentList");
  if (!list.length) {
    box.innerHTML = `<div class="empty-state">暂无评论正文记录。<br>同步小红书时会自动抓取部分笔记评论，也可点右上角「补抓更多评论」。<br>B站近期若本身没有新评论，这里会显示为空。</div>`;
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
      : `<span class="c-work-link">${inner}</span>`;
    return `<div class="c-item">
      <div class="c-top">
        ${av}
        <span class="c-author">${esc(c.author)}</span>
        <span class="tag-mini ${c.platform}">${PLATFORM_NAMES[c.platform]}</span>
        ${replyBadge}
        <span class="c-time">${esc(c.create_date || "")}</span>
      </div>
      <div class="c-content">${esc(c.content)}</div>
      <div class="c-foot">
        ${footLeft}
        <span>赞 ${c.like_count || 0}</span>
      </div>
    </div>`;
  }).join("");
}

async function startSync(platform) {
  const r = await apiPost("/api/sync", { platform });
  if (r.status === 409) {
    toast("已有同步任务正在进行中");
    beginPollingStatus();
    return;
  }
  if (!r.data.ok) {
    toast(r.data.message || "启动同步失败");
    return;
  }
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
    } catch (e) {
      console.error(e);
    }
  };
  await timer();
  state.polling = setInterval(timer, 2000);
}

async function refreshDataOnly() {
  if (IS_READONLY) return loadDashboard();
  const days = document.getElementById("chartDays").value || "30";
  state.data = await apiGet(`/api/dashboard?days=${days}`);
  renderPlatformCards();
  renderChart();
  renderWorks();
  renderComments();
}

function renderSyncButtonsFromStatus() {
  apiGet("/api/sync/status").then(renderSyncStatus).catch(() => {});
}

function renderSyncStatus(st) {
  const running = !!st.running;
  document.getElementById("btnSyncAll").disabled = running;
  document.getElementById("syncSpinner").classList.toggle("show", running);
  document.getElementById("btnSyncAllText").textContent = running ? "正在同步..." : "一键同步全部";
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

function bindSeg(id, cb) {
  const el = document.getElementById(id);
  el.querySelectorAll("button").forEach((b) => {
    b.addEventListener("click", () => {
      el.querySelectorAll("button").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      cb(b.getAttribute("data-val"));
    });
  });
}

function initEvents() {
  document.getElementById("btnSyncAll").addEventListener("click", () => startSync("all"));
  document.getElementById("btnFetchMoreComments").addEventListener("click", async () => {
    const r = await apiPost("/api/comments/fetch_more", { count: 25 });
    if (r.status === 409) { toast("已有同步任务正在运行"); beginPollingStatus(); return; }
    if (r.data.ok) { toast("开始补抓更多小红书评论正文"); document.getElementById("syncBanner").classList.remove("hidden"); beginPollingStatus(); }
    else toast(r.data.message || "启动失败");
  });
  document.getElementById("btnToggleLogs").addEventListener("click", () => {
    document.getElementById("syncLogs").classList.toggle("hidden");
  });

  bindSeg("chartPlatformSeg", (v) => { state.chartPlatform = v; renderChart(); });
  bindSeg("chartMetricSeg", (v) => { state.chartMetric = v; renderChart(); });
  bindSeg("workPlatformSeg", (v) => { state.workPlatform = v; state.workPage = 1; renderWorks(); });
  bindSeg("commentPlatformSeg", (v) => { state.commentPlatform = v; renderComments(); });

  document.getElementById("chartDays").addEventListener("change", loadDashboard);
  document.getElementById("workSort").addEventListener("change", (e) => { state.workSort = e.target.value; state.workPage = 1; renderWorks(); });
  document.getElementById("workSearch").addEventListener("input", (e) => { state.workSearch = e.target.value; state.workPage = 1; renderWorks(); });
  document.getElementById("onlyUnreplied").addEventListener("change", (e) => { state.onlyUnreplied = e.target.checked; renderComments(); });

  // Modals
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

  document.querySelectorAll("[data-close]").forEach((b) => {
    b.onclick = () => document.getElementById(b.getAttribute("data-close")).classList.add("hidden");
  });
  document.getElementById("btnDoctor").addEventListener("click", () => {
    document.getElementById("doctorModal").classList.remove("hidden");
    loadDoctor();
  });
  document.getElementById("btnDoctorReload").addEventListener("click", loadDoctor);

  document.querySelectorAll(".modal-mask").forEach((m) => {
    m.addEventListener("click", (e) => { if (e.target === m) m.classList.add("hidden"); });
  });
}

initEvents();
if (IS_READONLY) {
  ["btnSyncAll", "btnManual", "btnSettings", "btnFetchMoreComments", "btnDoctor"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = "none";
  });
  const exp = document.querySelector('a[href="/api/export.csv"]');
  if (exp) exp.style.display = "none";
  const sub = document.querySelector(".brand p");
  if (sub) sub.textContent = "抖音 · B站 · 小红书 — 公网只读数据看板（自动更新）";
  loadDashboard();
  setInterval(() => loadDashboard().catch(() => {}), 60000);
} else {
  loadDashboard().then(() => {
    apiGet("/api/sync/status").then((st) => { if (st.running) { document.getElementById("syncBanner").classList.remove("hidden"); beginPollingStatus(); } });
  });
  setInterval(() => { if (!state.polling) refreshDataOnly().catch(() => {}); }, 30000);
}


async function loadDoctor() {
  const box = document.getElementById("doctorBody");
  box.innerHTML = '<p class="muted">正在检测...</p>';
  try {
    const r = await apiGet("/api/doctor");
    const wbOk = r.webbridge && r.webbridge.ok;
    let html = `
      <div style="border:1px solid #edf0f5;border-radius:10px;padding:12px 14px;">
        <div style="font-weight:600;margin-bottom:4px;">${wbOk ? "✅" : "⚠️"} Kimi WebBridge 浏览器桥</div>
        <div class="small muted">${esc((r.webbridge && r.webbridge.message) || "")}</div>
      </div>
      <p class="small muted">本工作台通过 WebBridge 读取你本机 Chrome 的登录态。请确保用同一个 Chrome 登录你自己的抖音 / 小红书 / B站账号。</p>`;
    for (const p of ["douyin", "xiaohongshu", "bilibili"]) {
      const info = (r.platforms && r.platforms[p]) || {};
      const ok = info.cookie_logged_in || info.synced_logged_in;
      html += `
        <div style="border:1px solid #edf0f5;border-radius:10px;padding:12px 14px;display:flex;justify-content:space-between;align-items:center;gap:10px;">
          <div>
            <div style="font-weight:600;">${ok ? "✅" : "⭕"} ${esc(info.name || p)}</div>
            <div class="small muted">${ok ? ("已检测到登录状态" + (info.account_name ? "（" + esc(info.account_name) + "）" : "")) : "未检测到登录 Cookie，请在 Chrome 扫码登录你的账号"}</div>
          </div>
          <button class="btn btn-xs ${ok ? "btn-ghost" : "btn-primary"}" data-doc-login="${p}">${ok ? "重新登录" : "去登录"}</button>
        </div>`;
    }
    box.innerHTML = html;
    box.querySelectorAll("[data-doc-login]").forEach((b) => {
      b.onclick = async () => {
        const p = b.getAttribute("data-doc-login");
        await apiPost("/api/login", { platform: p });
        toast("已在你的 Chrome 打开登录页，完成扫码登录后回来点「重新检测」");
        setTimeout(loadDoctor, 5000);
      };
    });
  } catch (e) {
    box.innerHTML = '<p class="muted">检测失败：' + esc(String(e)) + '</p>';
  }
}
