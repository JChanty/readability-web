(() => {
  "use strict";

  const ROW_HEIGHT = 38;
  const BUFFER_ROWS = 10;
  const MAX_PREVIEW_LINES = 8000;
  const PREVIEW_RADIUS = 1500;
  const RECENT_STORAGE_KEY = "readability_recent_dirs_v1";
  const THEME_STORAGE_KEY = "readability_theme_v1";

  const DEFAULT_RULES = {
    COMMENT_LONG: { name: "冗长注释", weight: 2 },
    COMMENT_HISTORY: { name: "修改记录式注释", weight: 1 },
    COMMENT_BANNER: { name: "装饰性分隔横幅", weight: 1 },
    COMMENT_CODE: { name: "被注释掉的代码", weight: 1 },
    NAME_OPAQUE: { name: "含义不清的名称", weight: 2 },
    NAME_LEADING_UNDERSCORE: { name: "前导下划线变量名", weight: 1 },
    NAME_ALL_CAPS: { name: "全大写变量或常量", weight: 1 },
    CHECK_REDUNDANT: { name: "明显冗余的判断", weight: 3 },
    NESTING_DEEP: { name: "嵌套层级过深", weight: 2 },
    LINE_DENSE: { name: "晦涩单行或多语句", weight: 1 },
    FUNC_UNUSED: { name: "未见引用的小函数", weight: 2 },
    FUNC_LOW_USE: { name: "调用一到两次的小函数", weight: 1 },
  };

  const DEFAULT_CONFIG_LANGUAGES = new Set([
    "标记语言",
    "JSON",
    "键值配置",
    "YAML",
    "Godot 资源",
    "Godot 导入配置",
    "资源配置",
  ]);

  const STYLE_WEIGHTS = { COMMENT_HISTORY: 3, COMMENT_BANNER: 2, COMMENT_LONG: 1 };
  const PLACEHOLDER_NAMES = new Set([
    "aaa", "bbb", "foo", "bar", "baz", "tmp", "tmp1", "tmp2",
    "temp", "temp1", "temp2", "flag", "flag1", "flag2",
    "val1", "val2", "data", "data1", "data2", "xxx", "zzz",
  ]);

  const state = {
    mode: "detecting", // "server" | "standalone"
    model: "code-readability-v3",
    rules: { ...DEFAULT_RULES },
    configLanguages: new Set(DEFAULT_CONFIG_LANGUAGES),
    report: null,
    compareReport: null,
    compareName: "",
    elapsed: null,
    findingsByPath: new Map(),
    rulesByPath: new Map(),
    kindByPath: new Map(),
    filteredRows: [],
    selectedPath: null,
    selectedFinding: null,
    sortColumn: "style_score",
    descending: true,
    kindFilter: "all",
    languageFilter: "",
    ruleFilter: "",
    searchQuery: "",
    onlyIssues: false,
    onlySignals: false,
    scanning: false,
    recentDirs: [],
    fileCache: new Map(), // path -> string[]
    standaloneFiles: new Map(), // relPath -> File
    pingTimer: null,
    searchDebounce: null,
    previewStartLine: 1,
    previewPath: null,
  };

  const el = {};

  function cacheDom() {
    const ids = [
      "mode-badge", "compare-badge", "btn-compare", "btn-import-json",
      "btn-export-json", "btn-export-md", "btn-theme", "theme-label",
      "input-compare-file", "input-import-json", "input-webkit-dir",
      "dir-input", "btn-browse", "btn-scan", "recent-dirs-bar", "recent-chips",
      "scan-progress", "kpi-val-0", "kpi-sub-0", "kpi-val-1", "kpi-delta-1",
      "kpi-sub-1", "kpi-score-card", "kpi-val-2", "kpi-sub-2", "kpi-val-3", "kpi-sub-3",
      "search-input", "btn-clear-search", "lang-select", "rule-select",
      "chk-only-issues", "chk-only-signals", "filter-count",
      "file-table-head", "file-viewport", "file-spacer", "file-rows", "file-empty",
      "details-title", "btn-copy-rel", "btn-open-selected", "btn-reveal-selected",
      "detail-tbody", "detail-empty", "preview-title", "btn-copy-loc", "code-preview",
      "rule-chart", "lang-tbody", "tab-btn-overview", "overview-meta",
      "error-tbody", "error-empty", "status-text", "toast-container",
    ];
    for (const id of ids) {
      el[id] = document.getElementById(id);
    }
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtInt(n) {
    return Number(n || 0).toLocaleString("zh-CN");
  }

  function fmtScore(n) {
    return Number(n || 0).toFixed(2);
  }

  function calcScore(points, codeLines) {
    return Math.round((1000 * points) / Math.max(codeLines, 1) * 100) / 100;
  }

  function showToast(message, variant = "info") {
    const node = document.createElement("div");
    node.className = `toast ${variant}`;
    node.textContent = message;
    el["toast-container"].appendChild(node);
    setTimeout(() => {
      node.style.opacity = "0";
      node.style.transition = "opacity 0.2s ease";
      setTimeout(() => node.remove(), 220);
    }, 2600);
  }

  function setStatus(text) {
    el["status-text"].textContent = text;
  }

  function applyTheme(theme) {
    const chosen = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", chosen);
    el["theme-label"].textContent = chosen === "dark" ? "浅色模式" : "深色模式";
    try {
      localStorage.setItem(THEME_STORAGE_KEY, chosen);
    } catch (_e) {}
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme");
    applyTheme(current === "dark" ? "light" : "dark");
  }

  function loadRecentDirs(serverDirs) {
    let stored = [];
    try {
      stored = JSON.parse(localStorage.getItem(RECENT_STORAGE_KEY) || "[]");
      if (!Array.isArray(stored)) stored = [];
    } catch (_e) {
      stored = [];
    }
    const merged = [];
    const seen = new Set();
    for (const dir of [...stored, ...(serverDirs || [])]) {
      if (typeof dir !== "string" || !dir.trim()) continue;
      const clean = dir.trim();
      if (!seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        merged.push(clean);
      }
    }
    state.recentDirs = merged.slice(0, 6);
    renderRecentDirs();
  }

  function rememberDir(dir) {
    const clean = (dir || "").trim();
    if (!clean) return;
    state.recentDirs = [
      clean,
      ...state.recentDirs.filter((d) => d.toLowerCase() !== clean.toLowerCase()),
    ].slice(0, 6);
    try {
      localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(state.recentDirs));
    } catch (_e) {}
    renderRecentDirs();
  }

  function renderRecentDirs() {
    if (state.mode !== "server" || state.recentDirs.length === 0) {
      el["recent-dirs-bar"].classList.add("hidden");
      return;
    }
    el["recent-dirs-bar"].classList.remove("hidden");
    const active = el["dir-input"].value.trim().toLowerCase();
    el["recent-chips"].innerHTML = state.recentDirs
      .map((dir) => {
        const parts = dir.split(/[\\/]+/).filter(Boolean);
        const shortName = parts.length >= 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : dir;
        const isActive = dir.toLowerCase() === active;
        return `<button type="button" class="chip-btn ${isActive ? "active" : ""}" data-dir="${escapeHtml(dir)}" title="${escapeHtml(dir)}">${escapeHtml(shortName)}</button>`;
      })
      .join("");
  }

  function computeStyleWeight(finding) {
    if (finding.rule === "NAME_OPAQUE") {
      const words = String(finding.detail || "").match(/[A-Za-z_][A-Za-z_0-9]*/g);
      if (words && words.length > 0) {
        const last = words[words.length - 1].replace(/^_+|_+$/g, "").toLowerCase();
        if (PLACEHOLDER_NAMES.has(last)) return 1;
      }
    }
    return STYLE_WEIGHTS[finding.rule] || 0;
  }

  function ensureReportEnriched(report) {
    if (!report || !Array.isArray(report.files) || !Array.isArray(report.findings)) {
      throw new Error("报告 JSON 格式无效：缺少 files 或 findings 字段。");
    }
    const byPath = new Map();
    const rulesByPath = new Map();
    for (const f of report.findings) {
      if (typeof f.style_weight !== "number") {
        f.style_weight = computeStyleWeight(f);
      }
      if (!byPath.has(f.path)) byPath.set(f.path, []);
      byPath.get(f.path).push(f);
      if (!rulesByPath.has(f.path)) rulesByPath.set(f.path, new Set());
      rulesByPath.get(f.path).add(f.rule);
    }

    const kindByPath = new Map();
    for (const row of report.files) {
      const list = byPath.get(row.path) || [];
      if (typeof row.style_hits !== "number") {
        const hits = list.filter((f) => f.style_weight > 0);
        row.style_hits = hits.length;
        row.style_points = hits.reduce((acc, f) => acc + f.style_weight, 0);
        row.style_score = calcScore(row.style_points, Math.max(100, row.code_lines || 0));
      }
      const kind = state.configLanguages.has(row.language) ? "配置与资源" : "源码";
      kindByPath.set(row.path, kind);
    }

    if (!report.style_model) {
      report.style_model = {
        meaning: "可见的模板式写法线索，不能用于判断代码作者。",
        normalization: "线索权重合计 ÷ max(代码行数, 100) × 1000",
        weights: { ...STYLE_WEIGHTS, PLACEHOLDER_NAME: 1 },
      };
    }

    state.findingsByPath = byPath;
    state.rulesByPath = rulesByPath;
    state.kindByPath = kindByPath;
  }

  async function apiJson(url, options = {}) {
    const resp = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || `请求失败 (${resp.status})`);
    }
    return data;
  }

  async function detectModeAndInit() {
    if (window.location.protocol === "file:") {
      enterStandaloneMode();
      return;
    }
    try {
      const cfg = await apiJson("/api/config", { method: "GET" });
      if (cfg && cfg.mode === "server") {
        state.mode = "server";
        state.model = cfg.model || state.model;
        if (cfg.rules) state.rules = cfg.rules;
        if (Array.isArray(cfg.configLanguages)) {
          state.configLanguages = new Set(cfg.configLanguages);
        }
        el["mode-badge"].textContent = "本地 Python 引擎";
        el["mode-badge"].className = "badge badge-success";
        el["dir-input"].value = cfg.defaultRoot || "";
        loadRecentDirs(cfg.recentDirs || []);
        startHeartbeat();
        await runServerScan(cfg.defaultRoot);
        return;
      }
    } catch (_err) {
      // Fall back to standalone mode
    }
    enterStandaloneMode();
  }

  function enterStandaloneMode() {
    state.mode = "standalone";
    el["mode-badge"].textContent = "离线浏览器模式";
    el["mode-badge"].className = "badge badge-purple";
    el["dir-input"].placeholder = "离线模式：点击「选择目录」扫描本地文件夹，或点击「导入 JSON」查看报告";
    el["dir-input"].readOnly = true;
    el["btn-scan"].textContent = "选择并扫描";
    el["recent-dirs-bar"].classList.add("hidden");
    setStatus("离线浏览器模式：请点击「选择目录」扫描本地代码文件夹，或点击右上角「导入 JSON」查看已有报告。");
  }

  function startHeartbeat() {
    if (state.pingTimer) clearInterval(state.pingTimer);
    state.pingTimer = setInterval(() => {
      fetch("/api/ping", { method: "POST", body: "{}" }).catch(() => {});
    }, 5000);
    window.addEventListener("pagehide", () => {
      if (navigator.sendBeacon) {
        navigator.sendBeacon("/api/bye", new Blob(["{}"], { type: "application/json" }));
      }
    });
  }

  function setScanningState(active) {
    state.scanning = active;
    el["btn-scan"].disabled = active;
    el["btn-browse"].disabled = active;
    if (active) {
      el["scan-progress"].classList.remove("hidden");
    } else {
      el["scan-progress"].classList.add("hidden");
    }
  }

  async function runServerScan(overrideRoot) {
    if (state.scanning) return;
    const root = (overrideRoot || el["dir-input"].value || "").trim();
    if (!root) {
      showToast("请输入或选择有效目录", "error");
      return;
    }
    setScanningState(true);
    setStatus(`正在扫描目录：${root}`);
    try {
      const res = await apiJson("/api/scan", {
        method: "POST",
        body: JSON.stringify({ root }),
      });
      state.fileCache.clear();
      state.standaloneFiles.clear();
      el["dir-input"].value = res.report.root || root;
      rememberDir(res.report.root || root);
      applyReport(res.report, res.elapsed);
      showToast(`扫描完成，共审查 ${fmtInt(res.report.file_count)} 个文件`, "success");
    } catch (err) {
      setStatus(`扫描失败：${err.message}`);
      showToast(err.message, "error");
    } finally {
      setScanningState(false);
    }
  }

  async function handleBrowse() {
    if (state.mode === "standalone") {
      el["input-webkit-dir"].click();
      return;
    }
    try {
      const res = await apiJson("/api/browse", {
        method: "POST",
        body: JSON.stringify({ initialDir: el["dir-input"].value.trim() }),
      });
      if (res.path) {
        el["dir-input"].value = res.path;
        await runServerScan(res.path);
      }
    } catch (err) {
      showToast(`打开目录选择器失败：${err.message}`, "error");
    }
  }

  function applyReport(report, elapsed = null) {
    ensureReportEnriched(report);
    state.report = report;
    state.elapsed = elapsed;
    state.selectedPath = null;
    state.selectedFinding = null;

    el["btn-export-json"].disabled = false;
    el["btn-export-md"].disabled = false;

    populateFilterSelects();
    renderKpis();
    renderDistributionTab();
    renderOverviewTab();
    refreshFiles();
  }

  function populateFilterSelects() {
    const report = state.report;
    const prevLang = state.languageFilter;
    const prevRule = state.ruleFilter;

    const langOptions = ['<option value="">全部语言 / 类型</option>'];
    for (const item of report.languages || []) {
      langOptions.push(
        `<option value="${escapeHtml(item.language)}">${escapeHtml(item.language)} (${fmtInt(item.files)})</option>`
      );
    }
    el["lang-select"].innerHTML = langOptions.join("");
    if ([...el["lang-select"].options].some((o) => o.value === prevLang)) {
      el["lang-select"].value = prevLang;
    } else {
      state.languageFilter = "";
      el["lang-select"].value = "";
    }

    const ruleOptions = ['<option value="">全部规则</option>'];
    const sortedRules = [...(report.rules || [])].sort((a, b) => b.points - a.points || b.count - a.count);
    for (const rule of sortedRules) {
      ruleOptions.push(
        `<option value="${escapeHtml(rule.id)}">${escapeHtml(rule.name)} (${fmtInt(rule.count)})</option>`
      );
    }
    el["rule-select"].innerHTML = ruleOptions.join("");
    if ([...el["rule-select"].options].some((o) => o.value === prevRule)) {
      el["rule-select"].value = prevRule;
    } else {
      state.ruleFilter = "";
      el["rule-select"].value = "";
    }
  }

  function renderKpis() {
    const r = state.report;
    if (!r) return;
    const srcItems = (r.languages || []).filter((i) => i.kind === "源码");
    const cfgItems = (r.languages || []).filter((i) => i.kind === "配置与资源");
    const srcFiles = srcItems.reduce((s, i) => s + i.files, 0);
    const cfgFiles = cfgItems.reduce((s, i) => s + i.files, 0);
    const srcPoints = srcItems.reduce((s, i) => s + i.points, 0);
    const srcLines = srcItems.reduce((s, i) => s + i.code_lines, 0);
    const srcScore = srcItems.length ? calcScore(srcPoints, srcLines) : null;

    el["kpi-val-0"].textContent = fmtInt(r.file_count);
    el["kpi-sub-0"].textContent = `源码 ${fmtInt(srcFiles)} · 配置 ${fmtInt(cfgFiles)} · ${fmtInt(r.code_lines)} 行`;

    const deltaEl = el["kpi-delta-1"];
    deltaEl.classList.add("hidden");
    if (srcScore === null) {
      el["kpi-val-1"].textContent = "—";
      el["kpi-sub-1"].textContent = "当前范围内无源码文件";
      el["kpi-score-card"].setAttribute("data-accent", "blue");
    } else {
      el["kpi-val-1"].textContent = fmtScore(srcScore);
      el["kpi-sub-1"].textContent = `源码 ${fmtInt(srcPoints)} 问题点 · 每千行越低越好`;
      const accent = srcScore < 20 ? "green" : srcScore < 50 ? "amber" : "red";
      el["kpi-score-card"].setAttribute("data-accent", accent);

      if (state.compareReport) {
        const oldSrc = (state.compareReport.languages || []).filter((i) => i.kind === "源码");
        if (oldSrc.length) {
          const oldScore = calcScore(
            oldSrc.reduce((s, i) => s + i.points, 0),
            oldSrc.reduce((s, i) => s + i.code_lines, 0)
          );
          const diff = srcScore - oldScore;
          const sign = diff > 0 ? "+" : "";
          deltaEl.textContent = `${diff <= 0 ? "▼" : "▲"} ${sign}${diff.toFixed(2)}`;
          deltaEl.className = `delta-pill ${diff <= 0 ? "badge-success" : "badge-danger"}`;
          deltaEl.classList.remove("hidden");
        }
      }
    }

    const aiFiles = r.files.filter((f) => f.style_hits > 0).length;
    const aiHits = r.files.reduce((s, f) => s + (f.style_hits || 0), 0);
    const aiPct = r.file_count ? ((100 * aiFiles) / r.file_count).toFixed(1) : "0.0";
    el["kpi-val-2"].textContent = fmtInt(aiFiles);
    el["kpi-sub-2"].textContent = `共 ${fmtInt(aiHits)} 条线索 · 占文件 ${aiPct}%`;

    const topRule = [...(r.rules || [])].sort((a, b) => b.points - a.points || b.count - a.count)[0];
    if (topRule && topRule.points > 0) {
      const share = r.points ? ((100 * topRule.points) / r.points).toFixed(1) : "0.0";
      el["kpi-val-3"].textContent = topRule.name;
      el["kpi-sub-3"].textContent = `${fmtInt(topRule.count)} 处 · ${fmtInt(topRule.points)} 点（占 ${share}%）`;
    } else {
      el["kpi-val-3"].textContent = "无命中问题";
      el["kpi-sub-3"].textContent = "全部规则均为 0 命中";
    }
  }

  function refreshFiles() {
    const r = state.report;
    if (!r) {
      state.filteredRows = [];
      renderVirtualRows();
      return;
    }

    const query = state.searchQuery.trim().toLowerCase();
    const rows = r.files.filter((row) => {
      if (state.kindFilter !== "all" && state.kindByPath.get(row.path) !== state.kindFilter) return false;
      if (state.languageFilter && row.language !== state.languageFilter) return false;
      if (state.ruleFilter) {
        const hitSet = state.rulesByPath.get(row.path);
        if (!hitSet || !hitSet.has(state.ruleFilter)) return false;
      }
      if (state.onlyIssues && row.points <= 0) return false;
      if (state.onlySignals && (row.style_hits || 0) <= 0) return false;
      if (query && !row.path.toLowerCase().includes(query)) return false;
      return true;
    });

    const col = state.sortColumn;
    const dir = state.descending ? -1 : 1;
    rows.sort((a, b) => {
      let cmp = 0;
      if (col === "path" || col === "language") {
        cmp = a[col].localeCompare(b[col], "en", { sensitivity: "base" });
      } else {
        cmp = (a[col] || 0) - (b[col] || 0);
      }
      if (cmp !== 0) return cmp * dir;
      return a.path.localeCompare(b.path, "en", { sensitivity: "base" });
    });

    state.filteredRows = rows;
    el["filter-count"].textContent = `显示 ${fmtInt(rows.length)} / ${fmtInt(r.file_count)}`;
    updateSortHeaders();
    el["file-spacer"].style.height = `${rows.length * ROW_HEIGHT}px`;

    if (rows.length === 0) {
      el["file-empty"].classList.remove("hidden");
      el["file-empty"].textContent = "没有符合当前筛选条件的文件";
    } else {
      el["file-empty"].classList.add("hidden");
    }

    // Keep selection if still present, else clear
    const stillExists = state.selectedPath && rows.some((row) => row.path === state.selectedPath);
    if (!stillExists) {
      state.selectedPath = null;
      state.selectedFinding = null;
      renderDetailsPanel();
    }

    renderVirtualRows();
    const errSuffix = r.read_errors && r.read_errors.length ? ` · ${r.read_errors.length} 个读取失败` : "";
    const elapsedSuffix = state.elapsed !== null ? ` · 耗时 ${state.elapsed}s` : "";
    setStatus(`显示 ${fmtInt(rows.length)} / ${fmtInt(r.file_count)} 个文件 · 负担分越低越好${elapsedSuffix}${errSuffix}`);
  }

  function updateSortHeaders() {
    el["file-table-head"].querySelectorAll(".th.sortable").forEach((btn) => {
      const col = btn.getAttribute("data-col");
      const arrow = btn.querySelector(".sort-arrow");
      if (col === state.sortColumn) {
        arrow.textContent = state.descending ? "▼" : "▲";
      } else {
        arrow.textContent = "";
      }
    });
  }

  function splitPathDisplay(relPath) {
    const idx = relPath.lastIndexOf("/");
    if (idx < 0) return `<span class="path-name">${escapeHtml(relPath)}</span>`;
    return `<span class="path-dir">${escapeHtml(relPath.slice(0, idx + 1))}</span><span class="path-name">${escapeHtml(relPath.slice(idx + 1))}</span>`;
  }

  function renderVirtualRows() {
    const rows = state.filteredRows;
    const viewport = el["file-viewport"];
    if (!rows.length) {
      el["file-rows"].innerHTML = "";
      return;
    }

    const scrollTop = viewport.scrollTop;
    const viewHeight = viewport.clientHeight || 400;
    const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - BUFFER_ROWS);
    const visibleCount = Math.ceil(viewHeight / ROW_HEIGHT) + BUFFER_ROWS * 2;
    const endIdx = Math.min(rows.length, startIdx + visibleCount);

    el["file-rows"].style.transform = `translateY(${startIdx * ROW_HEIGHT}px)`;
    const chunks = [];
    const canServerActions = state.mode === "server";

    for (let i = startIdx; i < endIdx; i++) {
      const row = rows[i];
      let rowTone = i % 2 ? "even" : "odd";
      if (row.score >= 80 && row.points >= 10) rowTone = "row-high";
      else if (row.style_hits > 0) rowTone = "row-ai";
      else if (row.points >= 20) rowTone = "row-med";

      const selectedCls = row.path === state.selectedPath ? "selected" : "";
      const scoreBadge =
        row.score >= 80
          ? "badge-danger"
          : row.score >= 30
            ? "badge-warning"
            : row.points > 0
              ? "badge-info"
              : "badge-neutral";

      chunks.push(`
        <div class="file-grid file-row ${rowTone} ${selectedCls}" data-path="${escapeHtml(row.path)}">
          <div class="cell" title="${escapeHtml(row.path)}">${splitPathDisplay(row.path)}</div>
          <div class="cell"><span class="lang-pill">${escapeHtml(row.language)}</span></div>
          <div class="cell align-right">${fmtInt(row.code_lines)}</div>
          <div class="cell align-right">${fmtScore(row.style_score)}</div>
          <div class="cell align-right">${row.style_hits > 0 ? `<span class="badge badge-purple">${row.style_hits}</span>` : "0"}</div>
          <div class="cell align-right">${row.points}</div>
          <div class="cell align-right"><span class="score-pill ${scoreBadge}">${fmtScore(row.score)}</span></div>
          <div class="cell align-center row-actions">
            ${
              canServerActions
                ? `<button type="button" class="row-action-btn" data-action="open" data-path="${escapeHtml(row.path)}" title="用默认程序打开">打开</button>
                   <button type="button" class="row-action-btn" data-action="reveal" data-path="${escapeHtml(row.path)}" title="在资源管理器中显示">定位</button>`
                : `<button type="button" class="row-action-btn" data-action="copy" data-path="${escapeHtml(row.path)}" title="复制路径">复制</button>`
            }
          </div>
        </div>
      `);
    }
    el["file-rows"].innerHTML = chunks.join("");
  }

  function selectFile(relPath) {
    if (!relPath) return;
    state.selectedPath = relPath;
    state.selectedFinding = null;
    renderVirtualRows();
    renderDetailsPanel();
  }

  function renderDetailsPanel() {
    const path = state.selectedPath;
    const tbody = el["detail-tbody"];
    if (!path || !state.report) {
      el["details-title"].textContent = "请选择上方文件查看问题明细";
      el["btn-copy-rel"].disabled = true;
      el["btn-open-selected"].disabled = true;
      el["btn-reveal-selected"].disabled = true;
      el["btn-copy-loc"].disabled = true;
      tbody.innerHTML = "";
      el["detail-empty"].classList.remove("hidden");
      clearPreview("选择文件以预览源码上下文");
      return;
    }

    const row = state.report.files.find((f) => f.path === path);
    el["details-title"].textContent = row
      ? `${row.path} · ${fmtInt(row.code_lines)} 行 · ${row.points} 点（负担分 ${fmtScore(row.score)}）`
      : path;
    el["btn-copy-rel"].disabled = false;
    el["btn-open-selected"].disabled = state.mode !== "server";
    el["btn-reveal-selected"].disabled = state.mode !== "server";
    el["btn-copy-loc"].disabled = true;

    const findings = [...(state.findingsByPath.get(path) || [])].sort(
      (a, b) => b.style_weight - a.style_weight || b.points - a.points || a.line - b.line
    );

    if (findings.length === 0) {
      tbody.innerHTML = "";
      el["detail-empty"].classList.remove("hidden");
      el["detail-empty"].textContent = "该文件没有命中可读性问题";
    } else {
      el["detail-empty"].classList.add("hidden");
      tbody.innerHTML = findings
        .map((f, idx) => {
          const ruleName = (state.rules[f.rule] && state.rules[f.rule].name) || f.rule;
          const cls = f.style_weight > 0 ? "detail-ai" : f.points >= 3 ? "detail-high" : "";
          return `
            <tr class="${cls}" data-idx="${idx}">
              <td class="col-line">${f.line}</td>
              <td class="col-rule">${escapeHtml(ruleName)}</td>
              <td class="col-pts">+${f.points}</td>
              <td class="col-ai">${f.style_weight || "—"}</td>
              <td>${escapeHtml(f.detail)}</td>
            </tr>
          `;
        })
        .join("");
    }

    const focusLine = findings.length ? findings[0].line : 1;
    loadCodePreview(path, findings, focusLine);
  }

  function clearPreview(msg) {
    state.previewPath = null;
    state.previewStartLine = 1;
    el["preview-title"].textContent = "代码预览";
    el["code-preview"].innerHTML = `<div class="empty-state compact">${escapeHtml(msg)}</div>`;
  }

  function highlightCodeLine(rawLine) {
    const trimmed = rawLine.trimStart();
    if (trimmed.startsWith("#") || trimmed.startsWith("//")) {
      return `<span class="tok-comment">${escapeHtml(rawLine)}</span>`;
    }
    return escapeHtml(rawLine).replace(
      /\b(func|var|const|signal|enum|class_name|extends|if|elif|else|for|while|match|return|await|pass|break|continue|def|class|import|from|async|try|except|function|let|export)\b/g,
      '<span class="tok-kw">$1</span>'
    );
  }

  async function readLinesForPreview(relPath) {
    if (state.fileCache.has(relPath)) return state.fileCache.get(relPath);
    if (state.mode === "server") {
      const data = await apiJson("/api/file", {
        method: "POST",
        body: JSON.stringify({ root: state.report.root, path: relPath }),
      });
      state.fileCache.set(relPath, data.lines || []);
      return data.lines || [];
    }
    const localFile = state.standaloneFiles.get(relPath);
    if (!localFile) {
      throw new Error("当前处于离线 JSON 查看模式，无法直接读取本地源码文件；请使用「选择目录」扫描或通过脚本启动。");
    }
    const text = await localFile.text();
    const lines = text.split(/\r?\n/);
    state.fileCache.set(relPath, lines);
    return lines;
  }

  async function loadCodePreview(relPath, findings, focusLine = 1) {
    el["preview-title"].textContent = `代码预览 · ${relPath.split("/").pop()}（加载中…）`;
    let lines;
    try {
      lines = await readLinesForPreview(relPath);
    } catch (err) {
      if (state.selectedPath === relPath) clearPreview(err.message);
      return;
    }
    if (state.selectedPath !== relPath) return;

    const total = lines.length;
    if (total === 0) {
      clearPreview("（空文件）");
      return;
    }

    let start = 1;
    let end = total;
    if (total > MAX_PREVIEW_LINES) {
      start = Math.max(1, focusLine - PREVIEW_RADIUS);
      end = Math.min(total, focusLine + PREVIEW_RADIUS);
    }

    state.previewPath = relPath;
    state.previewStartLine = start;
    const findingLines = new Set(findings.map((f) => f.line));
    const html = [];
    for (let ln = start; ln <= end; ln++) {
      const cls = ["code-line"];
      if (findingLines.has(ln)) cls.push("has-finding");
      if (ln === focusLine) cls.push("active-line");
      html.push(
        `<div class="${cls.join(" ")}" data-ln="${ln}"><span class="code-ln">${ln}</span><span class="code-src">${highlightCodeLine(lines[ln - 1] || "")}</span></div>`
      );
    }
    el["code-preview"].innerHTML = html.join("");
    scrollToPreviewLine(focusLine, relPath);
  }

  function scrollToPreviewLine(targetLine, relPath) {
    const fileName = (relPath || state.previewPath || "").split("/").pop();
    el["preview-title"].textContent = `代码预览 · ${fileName} · 第 ${targetLine} 行`;
    const viewer = el["code-preview"];
    const prevActive = viewer.querySelector(".code-line.active-line");
    if (prevActive) prevActive.classList.remove("active-line");
    const targetNode = viewer.querySelector(`.code-line[data-ln="${targetLine}"]`);
    if (targetNode) {
      targetNode.classList.add("active-line");
      const offset = targetNode.offsetTop - viewer.clientHeight * 0.35;
      viewer.scrollTop = Math.max(0, offset);
    } else if (state.previewPath === relPath && state.fileCache.has(relPath)) {
      const cached = state.fileCache.get(relPath);
      if (cached.length > MAX_PREVIEW_LINES) {
        const findings = state.findingsByPath.get(relPath) || [];
        loadCodePreview(relPath, findings, targetLine);
      }
    }
  }

  function renderDistributionTab() {
    const r = state.report;
    if (!r) return;

    const rules = [...(r.rules || [])].sort((a, b) => b.points - a.points || b.count - a.count);
    const maxPts = Math.max(...rules.map((x) => x.points), 1);
    const totalPts = r.points || 1;

    el["rule-chart"].innerHTML = rules
      .map((rule) => {
        const pct = rule.points ? Math.max(2, (100 * rule.points) / maxPts) : 0;
        const share = r.points ? Math.round((100 * rule.points) / totalPts) : 0;
        const isActive = state.ruleFilter === rule.id;
        const color =
          rule.points === maxPts && rule.points > 0
            ? "var(--warning)"
            : STYLE_WEIGHTS[rule.id]
              ? "var(--purple)"
              : "var(--accent)";
        return `
          <div class="rule-bar-row ${isActive ? "active" : ""}" data-rule="${escapeHtml(rule.id)}">
            <div class="rule-bar-name" title="${escapeHtml(rule.name)}">${escapeHtml(rule.name)}</div>
            <div class="rule-bar-track">
              <div class="rule-bar-fill" style="width:${pct.toFixed(1)}%;background:${color};"></div>
            </div>
            <div class="rule-bar-stat">${fmtInt(rule.count)} 处 · ${fmtInt(rule.points)} 点 (${share}%)</div>
          </div>
        `;
      })
      .join("");

    el["lang-tbody"].innerHTML = (r.languages || [])
      .map(
        (item) => `
          <tr data-lang="${escapeHtml(item.language)}">
            <td>${escapeHtml(item.language)}</td>
            <td class="align-center"><span class="lang-pill">${escapeHtml(item.kind)}</span></td>
            <td class="align-right">${fmtInt(item.files)}</td>
            <td class="align-right">${fmtInt(item.code_lines)}</td>
            <td class="align-right">${fmtInt(item.points)}</td>
            <td class="align-right">${fmtScore(item.score)}</td>
          </tr>
        `
      )
      .join("");
  }

  function renderOverviewTab() {
    const r = state.report;
    if (!r) return;
    const errors = r.read_errors || [];
    el["tab-btn-overview"].textContent = errors.length ? `扫描概览与异常 (${errors.length})` : "扫描概览与异常";

    const metaCards = [
      ["扫描根目录", r.root || "—"],
      ["巡检 / 识别 / 计分文件", `${fmtInt(r.discovered_files)} / ${fmtInt(r.recognized_files)} / ${fmtInt(r.file_count)}`],
      ["总代码行数 / 问题点", `${fmtInt(r.code_lines)} 行 / ${fmtInt(r.points)} 点`],
      ["全范围负担分 / 耗时", `${fmtScore(r.score)} 分/千行 · ${state.elapsed !== null ? `${state.elapsed}s` : "—"}`],
      ["规则版本", r.model || state.model],
      ["AI 线索公式", (r.style_model && r.style_model.normalization) || "—"],
    ];
    if (state.compareReport) {
      const old = state.compareReport;
      const dScore = r.score - old.score;
      const dPts = r.points - old.points;
      metaCards.push([
        `对比旧报告（${state.compareName || "已加载"}）`,
        `${fmtScore(old.score)} → ${fmtScore(r.score)} (${dScore >= 0 ? "+" : ""}${dScore.toFixed(2)}) · 问题点 ${dPts >= 0 ? "+" : ""}${dPts}`,
      ]);
    }

    el["overview-meta"].innerHTML = metaCards
      .map(
        ([label, val]) => `
          <div class="meta-item">
            <div class="meta-label">${escapeHtml(label)}</div>
            <div class="meta-val">${escapeHtml(val)}</div>
          </div>
        `
      )
      .join("");

    if (errors.length === 0) {
      el["error-tbody"].innerHTML = "";
      el["error-empty"].classList.remove("hidden");
    } else {
      el["error-empty"].classList.add("hidden");
      el["error-tbody"].innerHTML = errors
        .map(
          (err) => `
            <tr>
              <td>${escapeHtml(err.path)}</td>
              <td>${escapeHtml(err.error)}</td>
            </tr>
          `
        )
        .join("");
    }
  }

  async function serverFileAction(endpoint, relPath, successMsg) {
    if (state.mode !== "server" || !state.report) return;
    try {
      await apiJson(endpoint, {
        method: "POST",
        body: JSON.stringify({ root: state.report.root, path: relPath }),
      });
      setStatus(`${successMsg}：${relPath}`);
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function copyText(text, notice) {
    try {
      await navigator.clipboard.writeText(text);
      setStatus(notice);
      showToast(notice, "success");
    } catch (_err) {
      showToast("复制失败，请手动选中复制", "error");
    }
  }

  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function buildMarkdownReport(r) {
    const lines = [
      "# 代码可读性检查报告",
      "",
      `- **扫描目录**: \`${r.root}\``,
      `- **规则模型**: \`${r.model}\``,
      `- **巡检文件**: ${fmtInt(r.discovered_files)} 个（计分 ${fmtInt(r.file_count)} 个，共 ${fmtInt(r.code_lines)} 行）`,
      `- **全范围负担分**: ${fmtScore(r.score)} / 千行（总问题点 ${fmtInt(r.points)}）`,
    ];
    if (state.compareReport) {
      const old = state.compareReport;
      const dScore = r.score - old.score;
      const dPts = r.points - old.points;
      lines.push(
        `- **对比旧报告**: ${fmtScore(old.score)} → ${fmtScore(r.score)} (${dScore >= 0 ? "+" : ""}${dScore.toFixed(2)})，问题点 ${dPts >= 0 ? "+" : ""}${dPts}`
      );
    }
    lines.push("", "## 规则命中分布", "", "| 规则 | 命中数 | 权重 | 扣分 |", "| --- | ---: | ---: | ---: |");
    for (const rule of [...r.rules].sort((a, b) => b.points - a.points || b.count - a.count)) {
      lines.push(`| ${rule.name} | ${fmtInt(rule.count)} | ${rule.weight} | ${fmtInt(rule.points)} |`);
    }
    lines.push("", "## 语言与文件类型", "", "| 语言 / 类型 | 分类 | 文件数 | 代码行 | 问题点 | 负担分 |", "| --- | --- | ---: | ---: | ---: | ---: |");
    for (const item of r.languages) {
      lines.push(`| ${item.language} | ${item.kind} | ${fmtInt(item.files)} | ${fmtInt(item.code_lines)} | ${fmtInt(item.points)} | ${fmtScore(item.score)} |`);
    }
    const top = r.files.filter((f) => f.points > 0 || f.style_hits > 0).slice(0, 30);
    if (top.length) {
      lines.push("", "## 重点复核文件（前 30）", "", "| 文件路径 | 语言 | 代码行 | AI 线索分 | 线索数 | 问题点 | 负担分 |", "| --- | --- | ---: | ---: | ---: | ---: | ---: |");
      for (const row of top) {
        lines.push(`| \`${row.path}\` | ${row.language} | ${fmtInt(row.code_lines)} | ${fmtScore(row.style_score)} | ${row.style_hits} | ${row.points} | ${fmtScore(row.score)} |`);
      }
    }
    lines.push("");
    return lines.join("\n");
  }

  // Standalone browser-side fallback scanner when launched via file://
  const STANDALONE_EXT_LANG = {
    ".gd": "GDScript",
    ".gdshader": "着色器", ".gdshaderinc": "着色器", ".glsl": "着色器", ".vert": "着色器", ".frag": "着色器", ".hlsl": "着色器",
    ".py": "Python", ".pyw": "Python", ".pyi": "Python",
    ".js": "JavaScript / TypeScript", ".jsx": "JavaScript / TypeScript", ".mjs": "JavaScript / TypeScript",
    ".ts": "JavaScript / TypeScript", ".tsx": "JavaScript / TypeScript", ".vue": "JavaScript / TypeScript",
    ".c": "C 系语言", ".h": "C 系语言", ".cpp": "C 系语言", ".hpp": "C 系语言", ".cs": "C 系语言",
    ".java": "C 系语言", ".go": "C 系语言", ".rs": "C 系语言",
    ".lua": "Lua",
    ".sh": "Shell", ".bash": "Shell", ".ps1": "PowerShell", ".bat": "Batch", ".cmd": "Batch",
    ".rb": "Ruby", ".php": "PHP", ".sql": "SQL",
    ".css": "Web 样式", ".scss": "Web 样式", ".less": "Web 样式",
    ".html": "标记语言", ".htm": "标记语言", ".xml": "标记语言", ".svg": "标记语言",
    ".json": "JSON", ".jsonc": "JSON",
    ".yml": "YAML", ".yaml": "YAML",
    ".ini": "键值配置", ".cfg": "键值配置", ".conf": "键值配置", ".toml": "键值配置",
    ".godot": "Godot 资源", ".tscn": "Godot 资源", ".tres": "Godot 资源", ".scn": "Godot 资源", ".res": "Godot 资源",
    ".import": "Godot 导入配置",
    ".atlas": "资源配置", ".spatlas": "资源配置",
  };
  const SKIP_DIRS = new Set([".git", ".godot", ".hg", ".svn", "__pycache__", ".venv", "node_modules", ".cache"]);
  const OPAQUE_NAMES = new Set([
    "aa", "aaa", "bb", "cc", "dd", "tt", "tmp", "tmp1", "tmp2", "temp", "temp1", "temp2",
    "flag", "flag1", "flag2", "val1", "val2", "data", "data1", "data2", "item2", "obj1", "obj2",
    "xxx", "zzz", "foo", "bar", "baz", "tugg", "sha", "sg", "ww", "bbb",
  ]);
  const NUMBERED_PLACEHOLDER_RE = /^(?:tmp|temp|val|var|item|flag|data|obj|res|ret|num|str|arr|list|dict)\d+$/i;
  const SHORT_MATH_NAMES = new Set(["x", "y", "z", "w", "u", "v", "i", "j", "k", "n", "r", "t", "a", "b", "d", "g", "p"]);
  const HISTORY_RE = /^(?:[★◆✅ ]*(?:(?:关键|核心|本次)?(?:修改|改动|新增|优化|修复)[：:]|【新增】|(?:这里|现在|原来).{0,12}(?:改成|改为|替换)|(?:删掉|删除了|已删除|新增变量|替换原有))|\(?\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?\)?[ \t]*(?:修复|修改|新增|改动|优化|调整|重构|fix|fixed|update|updated|change|changed|refactor))/i;
  const BANNER_RE = /^[=\-*~#─━═_+·•]{5,}(?:[ \t]+.{1,40}[ \t]+[=\-*~#─━═_+·•]{5,})?$/;
  const CODE_COMMENT_RE = /^(?:(?:@onready\s+|static\s+)?(?:var|const|let|func|function)\s+\w+|(?:if|elif|for|while)\s+.+[:{]|return\s+\S|(?:[\w.$%/]+)\s*(?:\+=|-=|:=|=(?!=))\s*\S|\$[\w/]+(?:\.\w+)+\(.+\))/;
  const REDUNDANT_RULES = [
    { re: /(?<![.\w])([A-Za-z_]\w*)[ \t]*!=[ \t]*null[ \t]+and[ \t]+is_instance_valid\([ \t]*\1[ \t]*\)/, detail: "is_instance_valid 已覆盖判空" },
    { re: /(?<![.\w])([A-Za-z_]\w*)[ \t]*==[ \t]*null[ \t]+or[ \t]+not[ \t]+is_instance_valid\([ \t]*\1[ \t]*\)/, detail: "is_instance_valid 已覆盖判空" },
    { re: /\bis_instance_valid\([ \t]*([A-Za-z_]\w*)[ \t]*\)[ \t]+and[ \t]+\1[ \t]*!=[ \t]*null\b/, detail: "is_instance_valid 后再次判空" },
    { re: /\bnot[ \t]+is_instance_valid\([ \t]*([A-Za-z_]\w*)[ \t]*\)[ \t]+or[ \t]+\1[ \t]*==[ \t]*null\b/, detail: "is_instance_valid 后再次判空" },
    { re: /(?<![.\w])([A-Za-z_]\w*)[ \t]*!=[ \t]*null[ \t]+and[ \t]+\1[ \t]+is[ \t]+[A-Za-z_]\w*/, detail: "is 类型判断已排除 null" },
    { re: /(?<!not )(?<![.\w])([A-Za-z_]\w*)[ \t]+(?:and|or|\&\&|\|\|)[ \t]+\1(?=[ \t]*[:){]?[ \t]*$)/, detail: "重复检查同一个变量" },
    { re: /(?<![=!<>])(?:===|!==|==|!=)[ \t]*(?:true|false|True|False)\b/, detail: "无需与布尔常量比较，可直接写条件表达式" },
    { re: /^[ \t]*(?:if|elif|elseif|while)[ \t]*\(?\s*(?:true|false|True|False)\s*(?:\)|:|\bthen\b)/, detail: "条件为布尔常量" },
    { re: /(?<![.\w])([A-Za-z_]\w*)[ \t]+is[ \t]+not[ \t]+None[ \t]+and[ \t]+isinstance\([ \t]*\1[ \t]*,/, detail: "isinstance 已排除 None", langs: new Set(["Python"]) },
    { re: /(?<![.\w])([A-Za-z_]\w*)[ \t]*!==?[ \t]*null[ \t]*&&[ \t]*\1[ \t]+instanceof\b/, detail: "instanceof 已排除 null", langs: new Set(["JavaScript / TypeScript"]) },
  ];
  const STANDALONE_BRACE_LANGS = new Set(["JavaScript / TypeScript", "C 系语言", "着色器", "PHP"]);
  const STANDALONE_CONTROL_HEADER_RE = /\b(?:if|else|for|while|switch|try|catch|do)\b/;
  const STANDALONE_BINDINGS = {
    Python: /^[ \t]*([A-Za-z_]\w*)\s*(?::[ \t]*[\w.\[\], |]+)?[ \t]*=[^=]/g,
    "JavaScript / TypeScript": /\b(?:var|let|const)[ \t]+([A-Za-z_]\w*)/g,
    "C 系语言": /\b(?:int|bool|double|float|char|string|auto|var|let|const|long|short)[ \t]+([A-Za-z_]\w*)(?=[ \t]*(?:[:=;,)\n]|$))/g,
    "着色器": /\b(?:float|int|uint|bool|[biu]?vec[234]|mat[234]|sampler2D)[ \t]+([A-Za-z_]\w*)(?=[ \t]*(?:[:=;,)]|$))/g,
    Lua: /\blocal[ \t]+([A-Za-z_]\w*)[ \t]*(?:=|,|$)/g,
  };

  function displayWidth(text) {
    let width = 0;
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (
        (cp >= 0x1100 && cp <= 0x115f) ||
        (cp >= 0x2e80 && cp <= 0xa4cf) ||
        (cp >= 0xac00 && cp <= 0xd7a3) ||
        (cp >= 0xf900 && cp <= 0xfaff) ||
        (cp >= 0xfe10 && cp <= 0xfe6f) ||
        (cp >= 0xff01 && cp <= 0xff60) ||
        (cp >= 0xffe0 && cp <= 0xffe6) ||
        (cp >= 0x20000 && cp <= 0x2fffd)
      ) {
        width += 2;
      } else {
        width += 1;
      }
    }
    return width;
  }

  function isOpaqueName(name, context) {
    const bare = name.replace(/^_+|_+$/g, "");
    if (!bare) return false;
    if (bare === "bar" && /\b(?:Texture)?ProgressBar\b/.test(context)) return false;
    if (OPAQUE_NAMES.has(bare.toLowerCase()) || NUMBERED_PLACEHOLDER_RE.test(bare)) return true;
    if (bare.length >= 36 || bare.split("_").filter(Boolean).length >= 6) return true;
    if (bare.length === 1 && /^[A-Za-z]$/.test(bare)) {
      if (
        SHORT_MATH_NAMES.has(bare) &&
        (/\b(?:sin|cos|lerp[fia]?|clamp[fia]?|Vector[234]|range|floori|ceili)\s*\(/.test(context) ||
          /[+\-*/%]/.test(context) ||
          bare === "x" || bare === "y" || bare === "z")
      ) {
        return false;
      }
      return true;
    }
    return /^([a-z])\1{2,}$/.test(bare);
  }

  function isLeadingUnderscoreName(name) {
    return name.startsWith("_") && name !== "_" && !(name.startsWith("__") && name.endsWith("__"));
  }

  function isAllCapsName(name) {
    if (!/^[A-Z][A-Z0-9_]+$/.test(name)) return false;
    let upper = 0;
    for (const ch of name) {
      if (ch >= "A" && ch <= "Z") upper += 1;
    }
    return upper >= 2;
  }

  function stripStringsForScan(line) {
    return line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, "S");
  }

  function analyzeStandaloneText(rel, language, text) {
    const lines = text.split(/\r?\n/);
    const codeLines = lines.filter((l) => l.trim().length > 0).length;
    const fileFindings = [];
    const slashCommentLangs = new Set(["着色器", "JavaScript / TypeScript", "C 系语言", "PHP", "Web 样式"]);
    const useSlash = slashCommentLangs.has(language);
    const seenLeading = new Set();
    const seenCaps = new Set();
    const skipStyleNames = language === "Batch" || language === "Shell";
    let block = [];
    let prevNonEmpty = "";

    // Indentation / brace nesting trackers
    const indentNest = language === "GDScript" || language === "Python";
    let funcBaseIndent = null;
    let indentStep = 4;
    let inDeepIndent = false;
    const indentCtrlStack = []; // for Python/GDScript: { indent, isElif }
    const braceStack = [];
    let braceCtrlDepth = 0;

    function flushBlock() {
      if (block.length >= 4) {
        const totalWidth = block.reduce((acc, item) => acc + item.width, 0);
        if (totalWidth > 280) {
          fileFindings.push({
            path: rel,
            line: block[0].line,
            rule: "COMMENT_LONG",
            points: 2,
            detail: `连续 ${block.length} 行注释，共约 ${totalWidth} 列`,
          });
        }
      }
      block = [];
    }

    for (let idx = 0; idx < lines.length; idx++) {
      const lineNo = idx + 1;
      const rawLine = lines[idx];
      const trimmed = rawLine.trim();
      const isHashComment = !useSlash && trimmed.startsWith("#");
      const isSlashComment = useSlash && trimmed.startsWith("//");

      if (isHashComment || isSlashComment) {
        if (block.length && lineNo !== block[block.length - 1].line + 1) flushBlock();
        const body = isHashComment ? trimmed.replace(/^#+/, "").trim() : trimmed.replace(/^\/+/, "").trim();
        const isDocComment = (isHashComment && trimmed.startsWith("##")) || (isSlashComment && trimmed.startsWith("///"));
        if (!body || /SPDX-License-Identifier|copyright|许可证/i.test(body)) {
          flushBlock();
          continue;
        }
        if (!isDocComment && BANNER_RE.test(body)) {
          fileFindings.push({ path: rel, line: lineNo, rule: "COMMENT_BANNER", points: 1, detail: body.slice(0, 70) });
          flushBlock();
          continue;
        }
        if (!isDocComment && CODE_COMMENT_RE.test(body)) {
          fileFindings.push({ path: rel, line: lineNo, rule: "COMMENT_CODE", points: 1, detail: body.slice(0, 70) });
          flushBlock();
          continue;
        }
        if (HISTORY_RE.test(body)) {
          fileFindings.push({ path: rel, line: lineNo, rule: "COMMENT_HISTORY", points: 1, detail: body.slice(0, 70) });
        }
        const width = displayWidth(body);
        if (width > 110) {
          fileFindings.push({ path: rel, line: lineNo, rule: "COMMENT_LONG", points: 2, detail: `单行 ${width} 列（阈值 110）` });
        }
        if (width > 0) block.push({ line: lineNo, width });
        continue;
      }

      flushBlock();
      const cleanLine = stripStringsForScan(rawLine);
      const cleanTrimmed = cleanLine.trim();

      if (language === "GDScript") {
        const exported = cleanLine.includes("@export") || (prevNonEmpty.includes("@export") && !/\b(?:var|const)\b/.test(prevNonEmpty));
        const declRe = /\b(var|const)[ \t]+([A-Za-z_]\w*)/g;
        let m;
        while ((m = declRe.exec(cleanLine)) !== null) {
          const kind = m[1];
          const name = m[2];
          if (!exported && isLeadingUnderscoreName(name) && !seenLeading.has(name)) {
            seenLeading.add(name);
            fileFindings.push({ path: rel, line: lineNo, rule: "NAME_LEADING_UNDERSCORE", points: 1, detail: `变量 ${name}（建议去掉前导下划线）` });
          }
          if (!exported && isAllCapsName(name) && !seenCaps.has(name)) {
            seenCaps.add(name);
            const label = kind === "const" ? "常量" : "变量";
            fileFindings.push({ path: rel, line: lineNo, rule: "NAME_ALL_CAPS", points: 1, detail: `${label} ${name}（建议改用小写蛇形命名）` });
          }
          if (isOpaqueName(name, trimmed)) {
            fileFindings.push({ path: rel, line: lineNo, rule: "NAME_OPAQUE", points: 2, detail: `变量 ${name}` });
          }
        }
      } else if (!skipStyleNames && STANDALONE_BINDINGS[language]) {
        const bRe = new RegExp(STANDALONE_BINDINGS[language].source, STANDALONE_BINDINGS[language].flags);
        let m;
        while ((m = bRe.exec(cleanLine)) !== null) {
          const name = m[1];
          if (isOpaqueName(name, trimmed)) {
            fileFindings.push({ path: rel, line: lineNo, rule: "NAME_OPAQUE", points: 2, detail: `变量 ${name}` });
          }
          if (isLeadingUnderscoreName(name) && !seenLeading.has(name)) {
            seenLeading.add(name);
            fileFindings.push({ path: rel, line: lineNo, rule: "NAME_LEADING_UNDERSCORE", points: 1, detail: `变量 ${name}（建议去掉前导下划线）` });
          }
          if (isAllCapsName(name) && !seenCaps.has(name)) {
            seenCaps.add(name);
            fileFindings.push({ path: rel, line: lineNo, rule: "NAME_ALL_CAPS", points: 1, detail: `变量或常量 ${name}（建议改用小写或驼峰命名）` });
          }
        }
        if (language === "Python") {
          const selfRe = /^[ \t]*self\.(_[A-Za-z]\w*)[ \t]*=[^=]/g;
          let sm;
          while ((sm = selfRe.exec(cleanLine)) !== null) {
            const name = sm[1];
            if (isLeadingUnderscoreName(name) && !seenLeading.has(name)) {
              seenLeading.add(name);
              fileFindings.push({ path: rel, line: lineNo, rule: "NAME_LEADING_UNDERSCORE", points: 1, detail: `属性 ${name}（建议去掉前导下划线）` });
            }
          }
        }
      }

      for (const rRule of REDUNDANT_RULES) {
        if (rRule.langs && !rRule.langs.has(language)) continue;
        if (rRule.re.test(cleanLine)) {
          fileFindings.push({ path: rel, line: lineNo, rule: "CHECK_REDUNDANT", points: 3, detail: rRule.detail });
        }
      }

      const noParens = cleanLine.replace(/\([^()]*\)/g, "");
      if (/[ \t]*;[ \t]*[^;\s})]/.test(noParens)) {
        fileFindings.push({ path: rel, line: lineNo, rule: "LINE_DENSE", points: 1, detail: "请用独立行展示每条语句" });
      }
      if ((language === "GDScript" || language === "Python") && /\bif\b[^\n]+\belse\b[^\n]+\bif\b[^\n]+\belse\b/.test(cleanLine)) {
        fileFindings.push({ path: rel, line: lineNo, rule: "LINE_DENSE", points: 1, detail: "单行多层条件表达式，建议拆为清晰分支" });
      } else if (STANDALONE_BRACE_LANGS.has(language) && /(?<!\?)\?(?![.?:])[^:\n]+:(?!:)[^\n]*(?<!\?)\?(?![.?:])[^:\n]+:(?!:)/.test(cleanLine)) {
        fileFindings.push({ path: rel, line: lineNo, rule: "LINE_DENSE", points: 1, detail: "单行多层三元表达式，建议拆为清晰分支" });
      }

      // Nesting depth tracking
      if (indentNest && cleanTrimmed) {
        const expanded = rawLine.replace(/\t/g, "    ");
        const indent = expanded.length - expanded.trimStart().length;
        const isDef = language === "GDScript"
          ? /^(?:static[ \t]+)?func[ \t]+/.test(cleanTrimmed)
          : /^(?:async[ \t]+)?def[ \t]+/.test(cleanTrimmed);
        if (isDef) {
          funcBaseIndent = indent;
          indentStep = 4;
          inDeepIndent = false;
          indentCtrlStack.length = 0;
        } else if (funcBaseIndent !== null) {
          if (indent <= funcBaseIndent) {
            funcBaseIndent = null;
            inDeepIndent = false;
            indentCtrlStack.length = 0;
          } else {
            if (indent - funcBaseIndent < indentStep && indent - funcBaseIndent >= 2) {
              indentStep = indent - funcBaseIndent;
            }
            while (indentCtrlStack.length && indentCtrlStack[indentCtrlStack.length - 1] > indent) {
              indentCtrlStack.pop();
            }
            const isCtrl = language === "GDScript"
              ? /^(?:if|for|while|match)\b/.test(cleanTrimmed)
              : /^(?:if|for|async[ \t]+for|while|with|async[ \t]+with|try|match)\b/.test(cleanTrimmed);
            const isContinuation = /^(?:elif|else|except|finally)\b/.test(cleanTrimmed);
            if (!isContinuation) {
              while (indentCtrlStack.length && indentCtrlStack[indentCtrlStack.length - 1] === indent) {
                indentCtrlStack.pop();
              }
            }
            if (isCtrl) {
              indentCtrlStack.push(indent);
              const depth = indentCtrlStack.length;
              if (depth <= 3) {
                inDeepIndent = false;
              } else if (!inDeepIndent) {
                inDeepIndent = true;
                fileFindings.push({ path: rel, line: lineNo, rule: "NESTING_DEEP", points: 2, detail: `控制流嵌套达 ${depth} 层（建议 ≤ 3 层，可用早退守卫拍平）` });
              }
            } else if (indentCtrlStack.length <= 3) {
              inDeepIndent = false;
            }
          }
        }
      } else if (STANDALONE_BRACE_LANGS.has(language) && cleanTrimmed) {
        const braceRe = /[{}]/g;
        let bm;
        while ((bm = braceRe.exec(cleanLine)) !== null) {
          if (bm[0] === "{") {
            const before = cleanLine.slice(0, bm.index).trim();
            const header = before || prevNonEmpty;
            const isCtrl = STANDALONE_CONTROL_HEADER_RE.test(header);
            braceStack.push(isCtrl);
            if (isCtrl) {
              braceCtrlDepth += 1;
              if (braceCtrlDepth === 4) {
                fileFindings.push({ path: rel, line: lineNo, rule: "NESTING_DEEP", points: 2, detail: `控制流嵌套达 ${braceCtrlDepth} 层（建议 ≤ 3 层，可用早退守卫拍平）` });
              }
            }
          } else if (braceStack.length && braceStack.pop()) {
            braceCtrlDepth -= 1;
          }
        }
      }

      if (cleanTrimmed) {
        prevNonEmpty = cleanTrimmed;
      }
    }
    flushBlock();
    return { codeLines, fileFindings };
  }

  async function runStandaloneDirectoryScan(fileArray) {
    if (state.scanning) return;
    const allFiles = Array.from(fileArray || []);
    if (!allFiles.length) return;

    setScanningState(true);
    state.fileCache.clear();
    state.standaloneFiles.clear();

    const firstRel = allFiles[0].webkitRelativePath || allFiles[0].name;
    const rootName = firstRel.includes("/") ? firstRel.split("/")[0] : "本地目录";
    el["dir-input"].value = rootName;
    const started = performance.now();

    const findings = [];
    const files = [];
    const readErrors = [];
    const langTotals = new Map();
    const ruleCounts = {};
    for (const k of Object.keys(DEFAULT_RULES)) ruleCounts[k] = 0;

    try {
      const candidates = [];
      for (const file of allFiles) {
        const fullRel = file.webkitRelativePath || file.name;
        const rel = fullRel.includes("/") ? fullRel.slice(fullRel.indexOf("/") + 1) : fullRel;
        if (!rel || rel.split("/").some((seg) => SKIP_DIRS.has(seg))) continue;
        const dot = rel.lastIndexOf(".");
        const ext = dot >= 0 ? rel.slice(dot).toLowerCase() : "";
        const language = STANDALONE_EXT_LANG[ext];
        if (!language) continue;
        candidates.push({ file, rel, language });
      }

      const BATCH_SIZE = 24;
      for (let offset = 0; offset < candidates.length; offset += BATCH_SIZE) {
        const batch = candidates.slice(offset, offset + BATCH_SIZE);
        setStatus(`正在离线扫描：${Math.min(offset + batch.length, candidates.length)} / ${candidates.length} 个已识别文件…`);

        await Promise.all(
          batch.map(async ({ file, rel, language }) => {
            state.standaloneFiles.set(rel, file);
            let codeLines = 0;
            let pts = 0;
            const isConfig = DEFAULT_CONFIG_LANGUAGES.has(language);
            if (file.size <= 1024 * 1024) {
              try {
                const text = await file.text();
                if (isConfig) {
                  codeLines = text.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
                } else {
                  const res = analyzeStandaloneText(rel, language, text);
                  codeLines = res.codeLines;
                  for (const f of res.fileFindings) {
                    findings.push(f);
                    ruleCounts[f.rule] = (ruleCounts[f.rule] || 0) + 1;
                    pts += f.points;
                  }
                }
              } catch (err) {
                readErrors.push({ path: rel, error: err && err.message ? err.message : "读取文件失败" });
                return;
              }
            } else {
              codeLines = Math.max(1, Math.round(file.size / 40));
            }

            files.push({
              path: rel,
              language,
              code_lines: codeLines,
              points: pts,
              score: calcScore(pts, codeLines),
            });
            if (!langTotals.has(language)) {
              langTotals.set(language, {
                language,
                kind: isConfig ? "配置与资源" : "源码",
                files: 0,
                code_lines: 0,
                points: 0,
              });
            }
            const lt = langTotals.get(language);
            lt.files += 1;
            lt.code_lines += codeLines;
            lt.points += pts;
          })
        );

        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      if (files.length === 0) {
        setStatus(`所选文件夹中未发现可识别的代码或配置文件（共检查 ${fmtInt(allFiles.length)} 个文件）`);
        showToast(`未发现可识别的代码或配置文件（共检查 ${fmtInt(allFiles.length)} 个文件）`, "error");
        return;
      }

      findings.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
      const totalLines = files.reduce((s, f) => s + f.code_lines, 0);
      const totalPts = files.reduce((s, f) => s + f.points, 0);
      const languages = [...langTotals.values()]
        .map((l) => ({ ...l, score: calcScore(l.points, l.code_lines) }))
        .sort((a, b) => b.files - a.files || a.language.localeCompare(b.language));

      const report = {
        model: state.model,
        root: rootName,
        scope: [],
        discovered_files: allFiles.length,
        recognized_files: files.length,
        file_count: files.length,
        code_lines: totalLines,
        points: totalPts,
        score: calcScore(totalPts, totalLines),
        languages,
        rules: Object.entries(DEFAULT_RULES).map(([id, meta]) => ({
          id,
          name: meta.name,
          count: ruleCounts[id] || 0,
          weight: meta.weight,
          points: (ruleCounts[id] || 0) * meta.weight,
        })),
        files,
        findings,
        read_errors: readErrors,
      };
      const elapsed = Math.round(((performance.now() - started) / 1000) * 1000) / 1000;
      applyReport(report, elapsed);
      showToast(`离线扫描完成：${fmtInt(files.length)} 个文件`, "success");
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      setStatus(`离线扫描失败：${msg}`);
      showToast(`离线扫描失败：${msg}`, "error");
    } finally {
      setScanningState(false);
    }
  }

  function bindEvents() {
    el["btn-theme"].addEventListener("click", toggleTheme);

    el["btn-scan"].addEventListener("click", () => {
      if (state.mode === "standalone") {
        el["input-webkit-dir"].click();
      } else {
        runServerScan();
      }
    });

    el["btn-browse"].addEventListener("click", handleBrowse);
    el["dir-input"].addEventListener("keydown", (e) => {
      if (e.key === "Enter" && state.mode === "server") runServerScan();
    });

    el["recent-chips"].addEventListener("click", (e) => {
      const btn = e.target.closest(".chip-btn");
      if (!btn) return;
      const dir = btn.getAttribute("data-dir");
      if (dir) {
        el["dir-input"].value = dir;
        runServerScan(dir);
      }
    });

    el["input-webkit-dir"].addEventListener("change", (e) => {
      // Snapshot the live FileList BEFORE resetting e.target.value, otherwise clearing
      // the input immediately empties e.target.files across async awaits.
      const selectedFiles = Array.from(e.target.files || []);
      e.target.value = "";
      if (selectedFiles.length) {
        runStandaloneDirectoryScan(selectedFiles);
      }
    });

    el["btn-import-json"].addEventListener("click", () => el["input-import-json"].click());
    el["input-import-json"].addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        state.fileCache.clear();
        state.standaloneFiles.clear();
        el["dir-input"].value = data.root || file.name;
        applyReport(data, null);
        showToast(`已导入报告：${file.name}`, "success");
      } catch (err) {
        showToast(`导入失败：${err.message}`, "error");
      }
    });

    el["btn-compare"].addEventListener("click", () => {
      if (state.compareReport) {
        state.compareReport = null;
        state.compareName = "";
        el["compare-badge"].classList.add("hidden");
        el["btn-compare"].textContent = "对比旧报告";
        renderKpis();
        renderOverviewTab();
        showToast("已清除旧报告对比");
      } else {
        el["input-compare-file"].click();
      }
    });

    el["input-compare-file"].addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        if (data.model && data.model !== state.model) {
          throw new Error(`模型版本不匹配：期望 ${state.model}，实际 ${data.model}`);
        }
        if (typeof data.score !== "number" || typeof data.points !== "number") {
          throw new Error("旧报告缺少 score 或 points 字段");
        }
        state.compareReport = data;
        state.compareName = file.name;
        el["compare-badge"].textContent = `对比：${file.name}`;
        el["compare-badge"].classList.remove("hidden");
        el["btn-compare"].textContent = "清除对比";
        renderKpis();
        renderOverviewTab();
        showToast(`已加载对比报告：${file.name}`, "success");
      } catch (err) {
        showToast(`对比加载失败：${err.message}`, "error");
      }
    });

    el["btn-export-json"].addEventListener("click", () => {
      if (!state.report) return;
      downloadBlob(
        "wot_gdscript_readability.json",
        JSON.stringify(state.report, null, 2) + "\n",
        "application/json;charset=utf-8"
      );
      showToast("已导出 JSON 报告", "success");
    });

    el["btn-export-md"].addEventListener("click", () => {
      if (!state.report) return;
      downloadBlob(
        "wot_gdscript_readability.md",
        buildMarkdownReport(state.report),
        "text/markdown;charset=utf-8"
      );
      showToast("已导出 Markdown 报告", "success");
    });

    // Filters
    el["search-input"].addEventListener("input", () => {
      state.searchQuery = el["search-input"].value;
      el["btn-clear-search"].classList.toggle("hidden", !state.searchQuery);
      if (state.searchDebounce) clearTimeout(state.searchDebounce);
      state.searchDebounce = setTimeout(refreshFiles, 140);
    });

    el["btn-clear-search"].addEventListener("click", () => {
      state.searchQuery = "";
      el["search-input"].value = "";
      el["btn-clear-search"].classList.add("hidden");
      refreshFiles();
      el["search-input"].focus();
    });

    document.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.kindFilter = btn.getAttribute("data-kind") || "all";
        refreshFiles();
      });
    });

    el["lang-select"].addEventListener("change", () => {
      state.languageFilter = el["lang-select"].value;
      refreshFiles();
    });

    el["rule-select"].addEventListener("change", () => {
      state.ruleFilter = el["rule-select"].value;
      refreshFiles();
      renderDistributionTab();
    });

    el["chk-only-issues"].addEventListener("change", () => {
      state.onlyIssues = el["chk-only-issues"].checked;
      refreshFiles();
    });

    el["chk-only-signals"].addEventListener("change", () => {
      state.onlySignals = el["chk-only-signals"].checked;
      refreshFiles();
    });

    // Sortable headers
    el["file-table-head"].addEventListener("click", (e) => {
      const btn = e.target.closest(".th.sortable");
      if (!btn) return;
      const col = btn.getAttribute("data-col");
      if (state.sortColumn === col) {
        state.descending = !state.descending;
      } else {
        state.sortColumn = col;
        state.descending = col !== "path" && col !== "language";
      }
      refreshFiles();
    });

    // Virtual table scroll & row clicks
    el["file-viewport"].addEventListener("scroll", renderVirtualRows);

    el["file-rows"].addEventListener("click", (e) => {
      const actionBtn = e.target.closest(".row-action-btn");
      if (actionBtn) {
        e.stopPropagation();
        const action = actionBtn.getAttribute("data-action");
        const path = actionBtn.getAttribute("data-path");
        if (action === "open") serverFileAction("/api/open", path, "已打开文件");
        else if (action === "reveal") serverFileAction("/api/reveal", path, "已在资源管理器中显示");
        else if (action === "copy") copyText(path, `已复制路径：${path}`);
        return;
      }
      const rowEl = e.target.closest(".file-row");
      if (rowEl) {
        selectFile(rowEl.getAttribute("data-path"));
      }
    });

    el["file-rows"].addEventListener("dblclick", (e) => {
      if (e.target.closest(".row-action-btn")) return;
      const rowEl = e.target.closest(".file-row");
      if (rowEl && state.mode === "server") {
        serverFileAction("/api/open", rowEl.getAttribute("data-path"), "已打开文件");
      }
    });

    // Detail actions
    el["btn-copy-rel"].addEventListener("click", () => {
      if (state.selectedPath) copyText(state.selectedPath, `已复制路径：${state.selectedPath}`);
    });
    el["btn-open-selected"].addEventListener("click", () => {
      if (state.selectedPath) serverFileAction("/api/open", state.selectedPath, "已打开文件");
    });
    el["btn-reveal-selected"].addEventListener("click", () => {
      if (state.selectedPath) serverFileAction("/api/reveal", state.selectedPath, "已在资源管理器中显示");
    });
    el["btn-copy-loc"].addEventListener("click", () => {
      if (state.selectedFinding) {
        const loc = `${state.selectedFinding.path}:${state.selectedFinding.line}`;
        copyText(loc, `已复制行定位：${loc}`);
      }
    });

    el["detail-tbody"].addEventListener("click", (e) => {
      const tr = e.target.closest("tr");
      if (!tr || !state.selectedPath) return;
      const findings = [...(state.findingsByPath.get(state.selectedPath) || [])].sort(
        (a, b) => b.style_weight - a.style_weight || b.points - a.points || a.line - b.line
      );
      const finding = findings[Number(tr.getAttribute("data-idx"))];
      if (!finding) return;
      el["detail-tbody"].querySelectorAll("tr").forEach((r) => r.classList.remove("selected"));
      tr.classList.add("selected");
      state.selectedFinding = finding;
      el["btn-copy-loc"].disabled = false;
      scrollToPreviewLine(finding.line, finding.path);
    });

    el["detail-tbody"].addEventListener("dblclick", (e) => {
      const tr = e.target.closest("tr");
      if (!tr || !state.selectedPath) return;
      const findings = [...(state.findingsByPath.get(state.selectedPath) || [])].sort(
        (a, b) => b.style_weight - a.style_weight || b.points - a.points || a.line - b.line
      );
      const finding = findings[Number(tr.getAttribute("data-idx"))];
      if (finding) {
        const loc = `${finding.path}:${finding.line}`;
        copyText(loc, `已复制行定位：${loc}`);
      }
    });

    // Tabs
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.getAttribute("data-tab");
        document.querySelectorAll(".tab-btn").forEach((b) => {
          b.classList.remove("active");
          b.setAttribute("aria-selected", "false");
        });
        document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
        btn.classList.add("active");
        btn.setAttribute("aria-selected", "true");
        document.getElementById(`tab-${tab}`).classList.add("active");
      });
    });

    // Distribution clicks
    el["rule-chart"].addEventListener("click", (e) => {
      const row = e.target.closest(".rule-bar-row");
      if (!row) return;
      const ruleId = row.getAttribute("data-rule");
      state.ruleFilter = state.ruleFilter === ruleId ? "" : ruleId;
      el["rule-select"].value = state.ruleFilter;
      refreshFiles();
      renderDistributionTab();
    });

    el["lang-tbody"].addEventListener("click", (e) => {
      const tr = e.target.closest("tr");
      if (!tr) return;
      const lang = tr.getAttribute("data-lang");
      state.languageFilter = state.languageFilter === lang ? "" : lang;
      el["lang-select"].value = state.languageFilter;
      refreshFiles();
    });

    // Keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      if (e.key === "F5" && state.mode === "server") {
        e.preventDefault();
        runServerScan();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        el["search-input"].focus();
        el["search-input"].select();
      }
    });
  }

  function bootstrap() {
    cacheDom();
    let savedTheme = "light";
    try {
      savedTheme = localStorage.getItem(THEME_STORAGE_KEY) || "light";
    } catch (_e) {}
    applyTheme(savedTheme);
    bindEvents();
    detectModeAndInit();
  }

  document.addEventListener("DOMContentLoaded", bootstrap);
})();
