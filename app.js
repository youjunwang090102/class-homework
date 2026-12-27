import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc,
  addDoc, updateDoc, deleteDoc, query, where, orderBy, limit, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// ==========================================
// 1. 系統設定區
// ==========================================
const LIFF_ID = "2013422873-F7ItGDtm";

const firebaseConfig = {
  apiKey: "AIzaSyBQEZDxzWx-SlNfbatJU6Cu6YEvKPtf7Og",
  authDomain: "class-homework-system.firebaseapp.com",
  projectId: "class-homework-system",
  storageBucket: "class-homework-system.firebasestorage.app",
  messagingSenderId: "899137702570",
  appId: "1:899137702570:web:212e608276a4cf4ed6ded3"
};

// 快取時間（3 分鐘內重開或切換分頁不重複消耗 Firestore 讀取）
const CACHE_TTL_MS = 3 * 60 * 1000;
const FRESH_BADGE_MS = 24 * 60 * 60 * 1000; // NEW / 已更新 顯示時效（24 小時）
const PAST_FETCH_LIMIT = 30;

// 時間區間定義
const TIME_RANGES = [
  { key: "week", label: "未來一週" },
  { key: "month", label: "未來一月" },
  { key: "later", label: "一個月後" },
  { key: "past", label: "已過期" }
];

// 導師專區（1 項）
const TEACHER_TAGS = ["導師"];

// 班級幹部（19 項）
const OFFICER_TAGS = [
  "班長", "副班長", "風紀", "總務",
  "學藝A", "學藝B", "升學A", "升學B",
  "實習", "輔導", "內衛生", "外衛生",
  "服務A", "服務B", "環保A", "環保B",
  "資訊", "圖書", "康樂"
];

// 各科小老師（10 項）
const SUBJECT_TAGS = [
  "國文", "英文", "數學", "經濟", "會計",
  "數位科技", "金融", "商專", "程專", "商概"
];

const AVAILABLE_TAGS = [...TEACHER_TAGS, ...OFFICER_TAGS, ...SUBJECT_TAGS];

// ==========================================
// 2. 初始化與全域狀態
// ==========================================
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

let lineProfile = null;
let currentUser = null;
let allTasks = [];
let allUsers = [];
let currentTimeRange = "week";
let currentFilter = "ALL";
let editingTaskId = null;
let editingUserId = null;
let rangeMemoryCache = {};
let loadRequestSeq = 0;

const $ = (id) => document.getElementById(id);

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// 驗證並補全安全網址（僅允許 http / https）
function normalizeSafeUrl(raw = "") {
  const trimmed = String(raw).trim();
  if (!trimmed) return "";
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#].*)?$/i.test(trimmed) ? `https://${trimmed}` : "");
  if (!candidate) return "";
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    return "";
  }
  return "";
}

function getShortHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

// 將說明文字中的網址自動轉成可點擊超連結（保留安全跳脫與換行）
function formatDescriptionHtml(raw = "") {
  const text = String(raw);
  const urlRegex = /(https?:\/\/[^\s<>"'`\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+|www\.[^\s<>"'`\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+)/gi;
  let result = "";
  let lastIndex = 0;

  for (const match of text.matchAll(urlRegex)) {
    const fullMatch = match[0];
    const start = match.index;

    if (start > lastIndex) {
      result += escapeHtml(text.slice(lastIndex, start));
    }

    const trailingMatch = fullMatch.match(/[.,;:!?]+$/);
    const trailing = trailingMatch ? trailingMatch[0] : "";
    const rawUrl = trailing ? fullMatch.slice(0, -trailing.length) : fullMatch;
    const safeHref = normalizeSafeUrl(rawUrl);

    if (safeHref) {
      result += `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer" class="text-blue-600 underline decoration-blue-300 underline-offset-2 hover:text-blue-800 break-all">${escapeHtml(rawUrl)}</a>${escapeHtml(trailing)}`;
    } else {
      result += escapeHtml(fullMatch);
    }

    lastIndex = start + fullMatch.length;
  }

  if (lastIndex < text.length) {
    result += escapeHtml(text.slice(lastIndex));
  }
  return result;
}

// 取得本地偏移日期字串 YYYY-MM-DD
function getDateOffsetStr(days = 0) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getTodayStr() {
  return getDateOffsetStr(0);
}

function getWeekdayChar(dateStr) {
  const days = ["日", "一", "二", "三", "四", "五", "六"];
  return days[new Date(dateStr + "T00:00:00").getDay()];
}

function formatShortDate(dateStr) {
  const parts = String(dateStr).split("-");
  if (parts.length !== 3) return dateStr;
  return `${Number(parts[1])}/${Number(parts[2])}（${getWeekdayChar(dateStr)}）`;
}

function getRangeForDate(dueDate, pinned = false) {
  if (pinned || !dueDate) return "week";
  const today = getDateOffsetStr(0);
  const weekEnd = getDateOffsetStr(7);
  const monthEnd = getDateOffsetStr(30);

  if (dueDate < today) return "past";
  if (dueDate <= weekEnd) return "week";
  if (dueDate <= monthEnd) return "month";
  return "later";
}

function toMillis(ts) {
  if (!ts) return 0;
  if (typeof ts === "number") return ts;
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (typeof ts.seconds === "number") return ts.seconds * 1000;
  return 0;
}

function normalizeTaskDoc(d) {
  const data = d.data();
  return {
    id: d.id,
    ...data,
    link: data.link || "",
    pinned: Boolean(data.pinned),
    createdAtMs: toMillis(data.createdAt),
    updatedAtMs: toMillis(data.updatedAt)
  };
}

function generateBindCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function getCompletedIds() {
  const key = `done_tasks_${currentUser.id}`;
  try {
    return JSON.parse(localStorage.getItem(key) || "[]");
  } catch {
    return [];
  }
}

function toggleCompletedId(taskId) {
  const key = `done_tasks_${currentUser.id}`;
  let list = getCompletedIds();
  if (list.includes(taskId)) {
    list = list.filter((id) => id !== taskId);
  } else {
    list.push(taskId);
  }
  localStorage.setItem(key, JSON.stringify(list));
  renderTasks();
}

function getAllowedCategories() {
  if (!currentUser) return [];
  if (
    currentUser.role === "admin" ||
    currentUser.role === "teacher" ||
    (currentUser.allowedTags || []).includes("ALL")
  ) {
    return AVAILABLE_TAGS;
  }
  return (currentUser.allowedTags || []).filter((t) => AVAILABLE_TAGS.includes(t));
}

function canEditCategory(category) {
  if (!currentUser) return false;
  if (currentUser.role === "admin" || currentUser.role === "teacher") return true;
  return getAllowedCategories().includes(category);
}

function canPinTasks() {
  return Boolean(currentUser && (currentUser.role === "admin" || currentUser.role === "teacher"));
}

// 本機區間快取讀寫（v3 含連結、置頂與建立時間毫秒值）
function getCacheKey(range) {
  return `tasks_range_cache_v3_${range}`;
}

function readRangeCache(range) {
  const today = getTodayStr();
  const now = Date.now();

  const mem = rangeMemoryCache[range];
  if (mem && mem.date === today && now - mem.ts < CACHE_TTL_MS) {
    return mem.items;
  }

  try {
    const raw = localStorage.getItem(getCacheKey(range));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed.date === today && now - parsed.ts < CACHE_TTL_MS && Array.isArray(parsed.items)) {
      rangeMemoryCache[range] = parsed;
      return parsed.items;
    }
  } catch {
    // 忽略損壞的快取
  }
  return null;
}

function writeRangeCache(range, items) {
  const payload = { date: getTodayStr(), ts: Date.now(), items };
  rangeMemoryCache[range] = payload;
  try {
    localStorage.setItem(getCacheKey(range), JSON.stringify(payload));
  } catch {
    // localStorage 滿時僅保留記憶體快取
  }
}

function clearAllRangeCache() {
  rangeMemoryCache = {};
  for (const r of TIME_RANGES) {
    try {
      localStorage.removeItem(getCacheKey(r.key));
    } catch {
      // 忽略錯誤
    }
  }
}

// ==========================================
// 3. LIFF 啟動與身分驗證流程
// ==========================================
async function init() {
  try {
    await liff.init({ liffId: LIFF_ID });

    if (!liff.isLoggedIn()) {
      liff.login();
      return;
    }

    lineProfile = await liff.getProfile();
    $("loading-text").textContent = "正在比對班級帳號資料...";

    const q = query(collection(db, "users"), where("lineUserId", "==", lineProfile.userId));
    const snap = await getDocs(q);

    $("loading-view").classList.add("hidden");

    if (snap.empty) {
      $("bind-avatar").src = lineProfile.pictureUrl || "";
      $("bind-line-name").textContent = lineProfile.displayName;
      $("bind-view").classList.remove("hidden");
    } else {
      const userDoc = snap.docs[0];
      currentUser = { id: userDoc.id, ...userDoc.data() };
      enterApp();
    }
  } catch (err) {
    console.error("初始化失敗:", err);
    $("loading-text").textContent = "載入失敗：" + err.message;
  }
}

$("bind-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  let studentId = $("bind-student-id").value.trim();
  const inputCode = $("bind-code").value.trim().toUpperCase();
  const errEl = $("bind-error");
  errEl.classList.add("hidden");

  try {
    let userRef = doc(db, "users", studentId);
    let userSnap = await getDoc(userRef);

    if (!userSnap.exists() && /^\d$/.test(studentId)) {
      studentId = studentId.padStart(2, "0");
      userRef = doc(db, "users", studentId);
      userSnap = await getDoc(userRef);
    }

    if (!userSnap.exists() && studentId !== studentId.toUpperCase()) {
      studentId = studentId.toUpperCase();
      userRef = doc(db, "users", studentId);
      userSnap = await getDoc(userRef);
    }

    if (!userSnap.exists()) {
      errEl.textContent = "查無此座號／編號，請確認輸入是否正確。";
      errEl.classList.remove("hidden");
      return;
    }

    const data = userSnap.data();
    if (data.lineUserId) {
      errEl.textContent = "此帳號已綁定其他 LINE 帳號，若有誤請聯繫管理員解綁。";
      errEl.classList.remove("hidden");
      return;
    }

    if ((data.bindCode || "").toUpperCase() !== inputCode) {
      errEl.textContent = "學號（綁定碼）錯誤，請確認輸入是否正確。";
      errEl.classList.remove("hidden");
      return;
    }

    await updateDoc(userRef, {
      lineUserId: lineProfile.userId,
      lineDisplayName: lineProfile.displayName,
      bindCode: ""
    });

    currentUser = {
      id: studentId,
      ...data,
      lineUserId: lineProfile.userId,
      bindCode: ""
    };

    $("bind-view").classList.add("hidden");
    enterApp();
  } catch (err) {
    errEl.textContent = "綁定失敗：" + err.message;
    errEl.classList.remove("hidden");
  }
});

// ==========================================
// 4. 進入主系統、時間區間分頁與作業列表渲染
// ==========================================
function ensureTimeRangeUI() {
  const filtersEl = $("category-filters");
  if (!$("time-range-tabs")) {
    const wrapper = document.createElement("div");
    wrapper.id = "time-range-tabs";
    wrapper.className = "grid grid-cols-4 gap-1.5 bg-slate-200/70 p-1 rounded-xl mb-2.5";
    filtersEl.parentNode.insertBefore(wrapper, filtersEl);

    wrapper.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-range]");
      if (!btn) return;
      const nextRange = btn.dataset.range;
      if (nextRange === currentTimeRange) return;
      currentTimeRange = nextRange;
      renderTimeRangeTabs();
      loadTasksForRange(currentTimeRange, false);
    });
  }

  // 一鍵轉傳「今天回家要寫要讀（明天作業與考試）」快捷按鈕
  if (!$("btn-share-tomorrow")) {
    const digestBtn = document.createElement("button");
    digestBtn.id = "btn-share-tomorrow";
    digestBtn.type = "button";
    digestBtn.className =
      "w-full mb-3 py-2.5 px-3.5 rounded-xl bg-slate-800 hover:bg-slate-900 active:scale-[0.99] text-white text-xs font-semibold flex items-center justify-between shadow-sm transition";
    digestBtn.innerHTML = `
      <span>一鍵轉傳「今日作業&明日考試」</span>
      <span class="text-slate-300 font-normal"> ➔</span>
    `;
    digestBtn.addEventListener("click", shareTomorrowStudyCard);
    filtersEl.parentNode.insertBefore(digestBtn, filtersEl);
  }

  // 隱藏原本的統計文字，改放精簡的「重新整理」按鈕
  const countEl = $("task-count");
  if (countEl) {
    countEl.classList.add("hidden");
    countEl.textContent = "";
    if (!$("btn-refresh-tasks")) {
      const refreshBtn = document.createElement("button");
      refreshBtn.id = "btn-refresh-tasks";
      refreshBtn.type = "button";
      refreshBtn.className = "text-xs text-emerald-600 hover:underline font-medium";
      refreshBtn.textContent = "↻ 重新整理";
      refreshBtn.addEventListener("click", () => loadTasksForRange(currentTimeRange, true));
      countEl.insertAdjacentElement("afterend", refreshBtn);
    }
  }
}

function renderTimeRangeTabs() {
  const container = $("time-range-tabs");
  if (!container) return;
  container.innerHTML = TIME_RANGES.map((r) => {
    const active = currentTimeRange === r.key;
    return `
      <button type="button" data-range="${r.key}"
        class="py-2 px-1 rounded-lg text-xs font-semibold transition text-center ${
          active
            ? "bg-white text-emerald-700 shadow-sm"
            : "text-slate-600 hover:text-slate-800"
        }">
        ${escapeHtml(r.label)}
      </button>
    `;
  }).join("");
}

async function enterApp() {
  $("app-view").classList.remove("hidden");
  $("user-avatar").src = lineProfile.pictureUrl || "";
  $("user-name").textContent = currentUser.name;

  const isTeacherLike =
    currentUser.role === "teacher" ||
    currentUser.id === "00" ||
    (currentUser.titles || []).includes("導師");

  if (isTeacherLike) {
    $("user-seat").textContent = "師長";
    $("user-seat").className = "text-xs px-1.5 py-0.5 bg-purple-100 text-purple-700 font-semibold rounded";
  } else if (/^\d+$/.test(currentUser.id)) {
    $("user-seat").textContent = `${currentUser.id} 號`;
  } else {
    $("user-seat").textContent = currentUser.id;
  }

  const defaultTitle = currentUser.role === "teacher" ? "班級導師" : "一般同學";
  const titlesText = (currentUser.titles && currentUser.titles.length > 0)
    ? currentUser.titles.join("・")
    : defaultTitle;
  $("user-titles").textContent = titlesText;

  if (currentUser.role === "admin") {
    $("tab-admin").classList.remove("hidden");
  } else {
    $("tab-admin").classList.add("hidden");
  }

  if (getAllowedCategories().length > 0) {
    $("fab-add-task").classList.remove("hidden");
  } else {
    $("fab-add-task").classList.add("hidden");
  }

  ensureTimeRangeUI();
  renderTimeRangeTabs();
  renderCategoryFilters();
  await loadTasksForRange(currentTimeRange, false);
}

function renderCategoryFilters() {
  const container = $("category-filters");
  const filterItems = [
    { key: "ALL", label: "全部" },
    { key: "導師", label: "導師" },
    { key: "TYPE_EXAM", label: "考試" },
    { key: "GROUP_SUBJECT", label: "全部科目" },
    { key: "GROUP_OFFICER", label: "全部班務" },
    ...SUBJECT_TAGS.map((t) => ({ key: t, label: t })),
    ...OFFICER_TAGS.map((t) => ({ key: t, label: t }))
  ];

  container.innerHTML = filterItems.map(({ key, label }) => {
    const active = currentFilter === key;
    let activeColor = "bg-emerald-600 text-white shadow-sm";
    let idleColor = "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100";

    if (key === "導師") {
      activeColor = "bg-purple-600 text-white shadow-sm";
      idleColor = "bg-purple-50 text-purple-700 border border-purple-200 hover:bg-purple-100";
    } else if (key === "TYPE_EXAM") {
      activeColor = "bg-rose-600 text-white shadow-sm";
      idleColor = "bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100";
    }

    return `
      <button data-filter="${escapeHtml(key)}"
        class="px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition ${active ? activeColor : idleColor}">
        ${escapeHtml(label)}
      </button>
    `;
  }).join("");
}

$("category-filters").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-filter]");
  if (!btn) return;
  currentFilter = btn.dataset.filter;
  renderCategoryFilters();
  renderTasks();
});

$("toggle-hide-done").addEventListener("change", renderTasks);

// 依時間區間向 Firestore 按需查詢（皆為單欄位查詢，免建複合索引）
async function fetchTasksByRange(range) {
  const tasksCol = collection(db, "tasks");
  const today = getDateOffsetStr(0);
  const weekEnd = getDateOffsetStr(7);
  const monthEnd = getDateOffsetStr(30);

  if (range === "week") {
    const [pinnedSnap, undatedSnap, weekSnap] = await Promise.all([
      getDocs(query(tasksCol, where("pinned", "==", true))),
      getDocs(query(tasksCol, where("dueDate", "==", ""))),
      getDocs(query(tasksCol, where("dueDate", ">=", today), where("dueDate", "<=", weekEnd)))
    ]);
    const map = new Map();
    pinnedSnap.docs.forEach((d) => map.set(d.id, normalizeTaskDoc(d)));
    undatedSnap.docs.forEach((d) => map.set(d.id, normalizeTaskDoc(d)));
    weekSnap.docs.forEach((d) => map.set(d.id, normalizeTaskDoc(d)));
    return Array.from(map.values());
  }

  if (range === "month") {
    const snap = await getDocs(
      query(tasksCol, where("dueDate", ">", weekEnd), where("dueDate", "<=", monthEnd))
    );
    return snap.docs.map(normalizeTaskDoc);
  }

  if (range === "later") {
    const snap = await getDocs(query(tasksCol, where("dueDate", ">", monthEnd)));
    return snap.docs.map(normalizeTaskDoc);
  }

  const snap = await getDocs(
    query(
      tasksCol,
      where("dueDate", ">", ""),
      where("dueDate", "<", today),
      orderBy("dueDate", "desc"),
      limit(PAST_FETCH_LIMIT)
    )
  );
  return snap.docs.map(normalizeTaskDoc);
}

async function loadTasksForRange(range = currentTimeRange, forceRefresh = false) {
  const reqId = ++loadRequestSeq;
  const rangeMeta = TIME_RANGES.find((r) => r.key === range) || TIME_RANGES[0];

  if (!forceRefresh) {
    const cached = readRangeCache(range);
    if (cached) {
      allTasks = cached;
      renderTasks();
      return;
    }
  }

  const refreshBtn = $("btn-refresh-tasks");
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = "載入中...";
  }

  $("tasks-list").innerHTML = `
    <div class="text-center py-10 bg-white rounded-xl border border-slate-200 text-slate-400 text-sm">
      正在載入「${escapeHtml(rangeMeta.label)}」資料...
    </div>`;

  try {
    const items = await fetchTasksByRange(range);
    if (reqId !== loadRequestSeq) return;

    writeRangeCache(range, items);
    allTasks = items;
    renderTasks();
  } catch (err) {
    if (reqId !== loadRequestSeq) return;
    console.error("載入作業失敗:", err);
    $("tasks-list").innerHTML = `
      <div class="text-center py-10 bg-white rounded-xl border border-red-200 text-red-500 text-sm">
        載入失敗：${escapeHtml(err.message)}
      </div>`;
  } finally {
    if (reqId === loadRequestSeq && refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.textContent = "↻ 重新整理";
    }
  }
}

function getFreshnessBadge(task) {
  const now = Date.now();
  const createdMs = task.createdAtMs || toMillis(task.createdAt);
  const updatedMs = task.updatedAtMs || toMillis(task.updatedAt);

  if (createdMs && now - createdMs < FRESH_BADGE_MS) {
    return `<span class="text-[11px] px-1.5 py-0.5 rounded bg-red-500 text-white font-bold tracking-wide">NEW</span>`;
  }
  if (updatedMs && now - updatedMs < FRESH_BADGE_MS && (!createdMs || updatedMs - createdMs > 60000)) {
    return `<span class="text-[11px] px-1.5 py-0.5 rounded bg-sky-100 text-sky-700 font-bold">已更新</span>`;
  }
  return "";
}

function getDueBadge(dueDate, type) {
  const isExam = type === "exam";
  if (!dueDate) {
    if (type === "notice") {
      return `<span class="text-xs px-2 py-0.5 rounded bg-blue-50 text-blue-700 font-medium">常駐公告</span>`;
    }
    return `<span class="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-600">${isExam ? "未定考期" : "未定日期"}</span>`;
  }

  const safeDate = escapeHtml(dueDate);
  const today = getTodayStr();
  const diffMs = new Date(dueDate + "T00:00:00") - new Date(today + "T00:00:00");
  const diffDays = Math.round(diffMs / 86400000);

  if (diffDays < 0) {
    return `<span class="text-xs px-2 py-0.5 rounded bg-slate-200 text-slate-500">${isExam ? "已考完" : "已截止"} (${safeDate})</span>`;
  }
  if (diffDays === 0) {
    return `<span class="text-xs px-2 py-0.5 rounded bg-red-100 text-red-700 font-bold">${isExam ? "今天考試！" : "今天截止！"} (${safeDate})</span>`;
  }
  if (diffDays <= 3) {
    return `<span class="text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">剩 ${diffDays} 天${isExam ? "考試" : ""} (${safeDate})</span>`;
  }
  return `<span class="text-xs px-2 py-0.5 rounded bg-emerald-50 text-emerald-700">剩 ${diffDays} 天${isExam ? "考試" : ""} (${safeDate})</span>`;
}

function renderTasks() {
  const today = getTodayStr();
  const completedIds = getCompletedIds();
  const hideDone = $("toggle-hide-done").checked;
  const rangeMeta = TIME_RANGES.find((r) => r.key === currentTimeRange) || TIME_RANGES[0];

  let filtered = allTasks.filter((t) => {
    if (currentFilter === "TYPE_EXAM" && t.type !== "exam") return false;
    if (currentFilter === "GROUP_OFFICER" && !OFFICER_TAGS.includes(t.category)) return false;
    if (currentFilter === "GROUP_SUBJECT" && !SUBJECT_TAGS.includes(t.category)) return false;
    if (
      currentFilter !== "ALL" &&
      currentFilter !== "TYPE_EXAM" &&
      currentFilter !== "GROUP_OFFICER" &&
      currentFilter !== "GROUP_SUBJECT" &&
      t.category !== currentFilter
    ) {
      return false;
    }
    if (hideDone && completedIds.includes(t.id)) return false;
    return true;
  });

  filtered.sort((a, b) => {
    const aPinned = Boolean(a.pinned);
    const bPinned = Boolean(b.pinned);
    if (aPinned !== bPinned) return aPinned ? -1 : 1;

    if (currentTimeRange === "past") {
      return (b.dueDate || "").localeCompare(a.dueDate || "");
    }
    const aDate = a.dueDate || "9999-12-31";
    const bDate = b.dueDate || "9999-12-31";
    return aDate.localeCompare(bDate);
  });

  if (filtered.length === 0) {
    $("tasks-list").innerHTML = `
      <div class="text-center py-12 bg-white rounded-xl border border-slate-200 text-slate-400 text-sm px-4">
        「${escapeHtml(rangeMeta.label)}」目前沒有符合條件的項目，可切換上方時間區間查看其他排程。
      </div>`;
    return;
  }

  const allowPin = canPinTasks();

  $("tasks-list").innerHTML = filtered.map((t) => {
    const isDone = completedIds.includes(t.id);
    const isPast = t.dueDate && t.dueDate < today;
    const isPinned = Boolean(t.pinned);
    const editable = canEditCategory(t.category);
    const isTeacherTag = TEACHER_TAGS.includes(t.category);
    const isOfficerTag = OFFICER_TAGS.includes(t.category);
    const isExam = t.type === "exam";
    const safeLink = normalizeSafeUrl(t.link || "");
    const linkHost = safeLink ? getShortHost(safeLink) : "";

    const catBadgeColor = isTeacherTag
      ? "bg-purple-600 text-white"
      : (isOfficerTag ? "bg-sky-600 text-white" : "bg-emerald-600 text-white");

    let cardBorder = "border-slate-200";
    if (!isDone && !isPast) {
      if (isPinned) cardBorder = "border-amber-300 ring-1 ring-amber-200/70";
      else if (isExam) cardBorder = "border-rose-200";
      else if (isTeacherTag) cardBorder = "border-purple-200";
    }

    const typeMap = {
      homework: { label: "作業", color: "bg-slate-100 text-slate-700" },
      exam: { label: "考試", color: "bg-rose-100 text-rose-700 font-semibold" },
      notice: { label: "注意事項", color: "bg-indigo-50 text-indigo-700" }
    };
    const { label: typeLabel, color: typeColor } = typeMap[t.type] || typeMap.homework;

    return `
      <div class="bg-white rounded-xl border ${cardBorder} p-4 transition ${isDone || isPast ? "opacity-65" : "shadow-sm"}">
        <div class="flex items-start gap-3">
          <input type="checkbox" data-action="toggle-done" data-id="${escapeHtml(t.id)}" ${isDone ? "checked" : ""}
            class="mt-1 w-4 h-4 rounded text-emerald-600 cursor-pointer" />
          <div class="flex-1 min-w-0">
            <div class="flex flex-wrap items-center gap-1.5 mb-1.5">
              ${isPinned ? `<span class="text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-bold">📌 置頂</span>` : ""}
              ${getFreshnessBadge(t)}
              <span class="text-xs px-2 py-0.5 rounded font-semibold ${catBadgeColor}">${escapeHtml(t.category)}</span>
              <span class="text-xs px-2 py-0.5 rounded ${typeColor}">${typeLabel}</span>
              ${getDueBadge(t.dueDate, t.type)}
            </div>
            <h3 class="font-bold text-base text-slate-800 ${isDone ? "line-through text-slate-400" : ""}">
              ${escapeHtml(t.title)}
            </h3>
            ${t.description ? `<p class="text-sm text-slate-600 mt-1.5 whitespace-pre-wrap break-words">${formatDescriptionHtml(t.description)}</p>` : ""}
            ${safeLink ? `
              <div class="mt-2.5">
                <a href="${escapeHtml(safeLink)}" target="_blank" rel="noopener noreferrer"
                  class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 text-xs font-semibold transition max-w-full">
                  <span class="shrink-0">🔗</span>
                  <span class="truncate">開啟相關連結${linkHost ? `（${escapeHtml(linkHost)}）` : ""}</span>
                  <span class="shrink-0">↗</span>
                </a>
              </div>
            ` : ""}

            <div class="flex flex-wrap items-center justify-between gap-2 mt-3 pt-2.5 border-t border-slate-100 text-xs text-slate-400">
              <span>發佈者：${escapeHtml(t.authorName || "")}${t.authorTitles ? `（${escapeHtml(t.authorTitles)}）` : ""}</span>
              <div class="flex flex-wrap items-center gap-3">
                <button data-action="share-task" data-id="${escapeHtml(t.id)}" class="text-emerald-600 hover:underline font-medium">轉傳群組</button>
                ${allowPin ? `
                  <button data-action="toggle-pin" data-id="${escapeHtml(t.id)}" class="text-amber-600 hover:underline font-medium">${isPinned ? "取消置頂" : "置頂"}</button>
                ` : ""}
                ${editable ? `
                  <button data-action="edit-task" data-id="${escapeHtml(t.id)}" class="text-blue-600 hover:underline font-medium">編輯</button>
                  <button data-action="delete-task" data-id="${escapeHtml(t.id)}" class="text-red-500 hover:underline font-medium">刪除</button>
                ` : ""}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }).join("");
}

$("tasks-list").addEventListener("click", async (e) => {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const { action, id } = el.dataset;
  const task = allTasks.find((t) => t.id === id);
  if (!task) return;

  if (action === "toggle-done") {
    toggleCompletedId(id);
  } else if (action === "toggle-pin") {
    if (!canPinTasks()) return;
    await updateDoc(doc(db, "tasks", id), { pinned: !task.pinned });
    clearAllRangeCache();
    await loadTasksForRange(currentTimeRange, true);
  } else if (action === "edit-task") {
    if (!canEditCategory(task.category)) return;
    openTaskModal(task);
  } else if (action === "delete-task") {
    if (!canEditCategory(task.category)) return;
    if (!confirm(`確定要刪除「${task.title}」嗎？`)) return;
    await deleteDoc(doc(db, "tasks", id));
    clearAllRangeCache();
    await loadTasksForRange(currentTimeRange, true);
  } else if (action === "share-task") {
    await shareTaskToLine(task);
  }
});

// ==========================================
// 4-2. LINE Flex Message 單筆卡片與「今日回家要寫要讀」總覽卡片
// ==========================================
async function shareTaskToLine(task) {
  const isExam = task.type === "exam";
  const isTeacher = TEACHER_TAGS.includes(task.category);
  const isOfficer = OFFICER_TAGS.includes(task.category);

  let themeColor = "#059669";
  if (isExam) {
    themeColor = "#E11D48";
  } else if (isTeacher) {
    themeColor = "#9333EA";
  } else if (isOfficer) {
    themeColor = "#0284C7";
  }

  const typeLabelMap = {
    homework: "作業提醒",
    exam: "考試通知",
    notice: "注意事項"
  };
  const typeLabel = typeLabelMap[task.type] || "作業提醒";
  const categoryLabel = task.category || "班級公告";
  const safeTitle = (task.title || "").trim() || "（無標題）";
  const headerTitle = `${task.pinned ? "📌 " : ""}【${categoryLabel}】`;
  const liffUrl = `https://liff.line.me/${LIFF_ID}`;
  const safeLink = normalizeSafeUrl(task.link || "");

  let dueDisplay = task.type === "notice" ? "常駐公告" : (isExam ? "未定考期" : "未定日期");
  let dueColor = "#475569";

  if (task.dueDate) {
    const today = getTodayStr();
    const diffMs = new Date(task.dueDate + "T00:00:00") - new Date(today + "T00:00:00");
    const diffDays = Math.round(diffMs / 86400000);

    if (diffDays < 0) {
      dueDisplay = `${task.dueDate}（${isExam ? "已考完" : "已截止"}）`;
      dueColor = "#64748B";
    } else if (diffDays === 0) {
      dueDisplay = `${task.dueDate}（${isExam ? "今天考試！" : "今天截止！"}）`;
      dueColor = "#DC2626";
    } else if (diffDays <= 3) {
      dueDisplay = `${task.dueDate}（剩 ${diffDays} 天）`;
      dueColor = "#D97706";
    } else {
      dueDisplay = `${task.dueDate}（剩 ${diffDays} 天）`;
      dueColor = "#059669";
    }
  }

  const authorBase = task.authorName || "班級系統";
  const authorText = task.authorTitles ? `${authorBase}（${task.authorTitles}）` : authorBase;

  const bodyContents = [
    {
      type: "text",
      text: safeTitle,
      weight: "bold",
      size: "lg",
      color: "#0F172A",
      wrap: true
    },
    {
      type: "box",
      layout: "vertical",
      backgroundColor: "#F8FAFC",
      cornerRadius: "8px",
      paddingAll: "12px",
      spacing: "sm",
      contents: [
        {
          type: "box",
          layout: "horizontal",
          spacing: "sm",
          contents: [
            {
              type: "text",
              text: isExam ? "考試日期" : "截止期限",
              size: "xs",
              color: "#64748B",
              flex: 0
            },
            {
              type: "text",
              text: dueDisplay,
              size: "xs",
              weight: "bold",
              color: dueColor,
              align: "end",
              wrap: true,
              flex: 1
            }
          ]
        },
        {
          type: "box",
          layout: "horizontal",
          spacing: "sm",
          contents: [
            {
              type: "text",
              text: "發佈者",
              size: "xs",
              color: "#64748B",
              flex: 0
            },
            {
              type: "text",
              text: authorText,
              size: "xs",
              color: "#334155",
              align: "end",
              wrap: true,
              flex: 1
            }
          ]
        }
      ]
    }
  ];

  const rawDesc = (task.description || "").trim();
  if (rawDesc) {
    const trimmedDesc = rawDesc.length > 200
      ? rawDesc.slice(0, 200) + "...（請點下方按鈕查看完整內容）"
      : rawDesc;
    bodyContents.push(
      { type: "separator", color: "#E2E8F0" },
      {
        type: "text",
        text: trimmedDesc,
        size: "sm",
        color: "#475569",
        wrap: true
      }
    );
  }

  const footerContents = [];
  if (safeLink && safeLink.length <= 1000) {
    footerContents.push({
      type: "button",
      style: "secondary",
      height: "sm",
      action: {
        type: "uri",
        label: "🔗 開啟相關連結",
        uri: safeLink
      }
    });
  }
  footerContents.push({
    type: "button",
    style: "primary",
    color: themeColor,
    height: "sm",
    action: {
      type: "uri",
      label: "查看完整列表",
      uri: liffUrl
    }
  });

  const altText = `${headerTitle}${typeLabel}：${safeTitle}${task.dueDate ? `（${task.dueDate}）` : ""}`.slice(0, 380);

  const flexMessage = {
    type: "flex",
    altText,
    contents: {
      type: "bubble",
      header: {
        type: "box",
        layout: "horizontal",
        backgroundColor: themeColor,
        paddingAll: "14px",
        alignItems: "center",
        contents: [
          {
            type: "text",
            text: headerTitle,
            color: "#FFFFFF",
            weight: "bold",
            size: "sm",
            flex: 1
          },
          {
            type: "text",
            text: typeLabel,
            color: "#FFFFFF",
            size: "xs",
            weight: "bold",
            align: "end",
            flex: 0
          }
        ]
      },
      body: {
        type: "box",
        layout: "vertical",
        spacing: "md",
        paddingAll: "16px",
        contents: bodyContents
      },
      footer: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        paddingAll: "12px",
        paddingTop: "0px",
        contents: footerContents
      }
    }
  };

  if (liff.isApiAvailable("shareTargetPicker")) {
    try {
      await liff.shareTargetPicker([flexMessage]);
    } catch (err) {
      console.error("卡片分享失敗:", err);
      alert("卡片傳送失敗：" + err.message);
    }
  } else {
    const dueLabel = isExam ? "📅 考試日期：" : "⏰ 期限：";
    const linkLine = safeLink ? `\n🔗 相關連結：${safeLink}` : "";
    const fallbackMsg = `${headerTitle}${typeLabel}\n${safeTitle}${task.dueDate ? `\n${dueLabel}${task.dueDate}` : ""}${rawDesc ? `\n📌 說明：${rawDesc}` : ""}${linkLine}\n\n👉 查看完整列表：${liffUrl}`;
    await navigator.clipboard.writeText(fallbackMsg);
    alert("目前環境不支援直接轉傳卡片，已將文字複製到剪貼簿！");
  }
}

// 一鍵轉傳「今天回家要寫要讀」總覽卡片（明天要收的作業與要考的範圍；週末無排程自動看下週一）
async function shareTomorrowStudyCard() {
  const btn = $("btn-share-tomorrow");
  const origHtml = btn ? btn.innerHTML : "";
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span>正在整理明天要交的作業與考試...</span><span>⏳</span>`;
  }

  try {
    let weekTasks = readRangeCache("week");
    if (!weekTasks) {
      weekTasks = await fetchTasksByRange("week");
      writeRangeCache("week", weekTasks);
    }

    let targetDate = getDateOffsetStr(1);
    let targetLabel = "明天";
    const pickStudyItems = (dateStr) =>
      weekTasks.filter((t) => t.dueDate === dateStr && (t.type === "exam" || t.type === "homework"));

    let items = pickStudyItems(targetDate);

    // 週五或週六點擊時，若明天沒有排程，自動改抓下週一
    const tomorrowDay = new Date(targetDate + "T00:00:00").getDay();
    let checkedMonday = false;
    if (items.length === 0 && (tomorrowDay === 6 || tomorrowDay === 0)) {
      const mondayOffset = tomorrowDay === 6 ? 3 : 2;
      const mondayDate = getDateOffsetStr(mondayOffset);
      const mondayItems = pickStudyItems(mondayDate);
      checkedMonday = true;
      if (mondayItems.length > 0) {
        targetDate = mondayDate;
        targetLabel = "下週一";
        items = mondayItems;
      }
    }

    if (items.length === 0) {
      alert(
        checkedMonday
          ? "明天與下週一目前都沒有登記要交的作業或考試喔！"
          : `明天（${formatShortDate(targetDate)}）目前沒有登記要交的作業或考試喔！`
      );
      return;
    }

    const exams = items.filter((t) => t.type === "exam");
    const homeworks = items.filter((t) => t.type === "homework");
    const liffUrl = `https://liff.line.me/${LIFF_ID}`;
    const shortDate = formatShortDate(targetDate);

    const buildItemRows = (list, accentColor) =>
      list.slice(0, 8).map((item) => {
        const titleLine = `【${item.category || "其他"}】${(item.title || "").trim() || "（無標題）"}`;
        const rowContents = [
          {
            type: "text",
            text: titleLine,
            size: "sm",
            weight: "bold",
            color: "#0F172A",
            wrap: true
          }
        ];
        const desc = (item.description || "").trim().replace(/\s+/g, " ");
        if (desc) {
          rowContents.push({
            type: "text",
            text: desc.length > 75 ? desc.slice(0, 75) + "..." : desc,
            size: "xs",
            color: "#64748B",
            wrap: true,
            margin: "xs"
          });
        }
        return {
          type: "box",
          layout: "vertical",
          backgroundColor: "#F8FAFC",
          cornerRadius: "8px",
          paddingAll: "10px",
          borderWidth: "1px",
          borderColor: accentColor,
          contents: rowContents
        };
      });

    const bodyContents = [];

    if (exams.length > 0) {
      bodyContents.push(
        {
          type: "text",
          text: `✍️ ${targetLabel}考試範圍（${exams.length} 科）`,
          size: "xs",
          weight: "bold",
          color: "#E11D48"
        },
        ...buildItemRows(exams, "#FECDD3")
      );
    }

    if (exams.length > 0 && homeworks.length > 0) {
      bodyContents.push({ type: "separator", color: "#E2E8F0", margin: "md" });
    }

    if (homeworks.length > 0) {
      bodyContents.push(
        {
          type: "text",
          text: `📝 ${targetLabel}繳交作業（${homeworks.length} 項）`,
          size: "xs",
          weight: "bold",
          color: "#059669",
          margin: exams.length > 0 ? "md" : "none"
        },
        ...buildItemRows(homeworks, "#A7F3D0")
      );
    }

    if (exams.length > 8 || homeworks.length > 8) {
      bodyContents.push({
        type: "text",
        text: "※ 尚有更多項目，請點下方按鈕查看完整列表",
        size: "xxs",
        color: "#94A3B8",
        align: "center",
        margin: "sm"
      });
    }

    const summaryLine = `${targetLabel} ${shortDate}｜考試 ${exams.length} 科・作業 ${homeworks.length} 項`;
    const altText = `🎒 今日回家功課＆考試（${summaryLine}）`.slice(0, 380);

    const digestFlex = {
      type: "flex",
      altText,
      contents: {
        type: "bubble",
        header: {
          type: "box",
          layout: "vertical",
          backgroundColor: "#1E293B",
          paddingAll: "16px",
          spacing: "xs",
          contents: [
            {
              type: "text",
              text: "🎒 今日回家功課＆考試整理",
              color: "#FFFFFF",
              weight: "bold",
              size: "md"
            },
            {
              type: "text",
              text: summaryLine,
              color: "#CBD5E1",
              size: "xs"
            }
          ]
        },
        body: {
          type: "box",
          layout: "vertical",
          spacing: "sm",
          paddingAll: "14px",
          contents: bodyContents
        },
        footer: {
          type: "box",
          layout: "vertical",
          paddingAll: "12px",
          paddingTop: "0px",
          contents: [
            {
              type: "button",
              style: "primary",
              color: "#059669",
              height: "sm",
              action: {
                type: "uri",
                label: "打開系統勾選完成進度",
                uri: liffUrl
              }
            }
          ]
        }
      }
    };

    if (liff.isApiAvailable("shareTargetPicker")) {
      try {
        await liff.shareTargetPicker([digestFlex]);
      } catch (err) {
        console.error("今日功課卡片分享失敗:", err);
        alert("卡片傳送失敗：" + err.message);
      }
    } else {
      const lines = [`🎒 今日回家功課＆考試整理`, `📅 ${summaryLine}`];
      if (exams.length > 0) {
        lines.push("", `✍️ ${targetLabel}考試範圍：`);
        exams.forEach((e) => {
          const d = (e.description || "").trim();
          lines.push(`・【${e.category}】${e.title}${d ? `（${d}）` : ""}`);
        });
      }
      if (homeworks.length > 0) {
        lines.push("", `📝 ${targetLabel}繳交作業：`);
        homeworks.forEach((h) => {
          const d = (h.description || "").trim();
          lines.push(`・【${h.category}】${h.title}${d ? `（${d}）` : ""}`);
        });
      }
      lines.push("", `👉 查看完整列表：${liffUrl}`);
      await navigator.clipboard.writeText(lines.join("\n"));
      alert("目前環境不支援直接轉傳卡片，已將今日功課清單複製到剪貼簿！");
    }
  } catch (err) {
    console.error("整理今日功課失敗:", err);
    alert("整理資料失敗：" + err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
}

// ==========================================
// 5. 發佈與編輯作業表單
// ==========================================
function ensureExamTypeOption() {
  const select = $("task-type");
  if (!select.querySelector('option[value="exam"]')) {
    const opt = document.createElement("option");
    opt.value = "exam";
    opt.textContent = "考試";
    const noticeOpt = select.querySelector('option[value="notice"]');
    select.insertBefore(opt, noticeOpt);
  }
}

function ensureExtraFormFields() {
  const descEl = $("task-desc");
  const anchorEl = (descEl && descEl.parentElement) ? descEl.parentElement : null;

  if (!$("task-link-wrapper")) {
    const linkWrapper = document.createElement("div");
    linkWrapper.id = "task-link-wrapper";
    linkWrapper.innerHTML = `
      <label class="block text-sm font-medium mb-1">相關連結（選填）</label>
      <input type="text" id="task-link" inputmode="url" placeholder="例如 https://forms.gle/...（說明欄貼網址也會自動變連結）"
        class="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm" />
    `;
    if (anchorEl) {
      anchorEl.insertAdjacentElement("afterend", linkWrapper);
    } else {
      $("task-form").appendChild(linkWrapper);
    }
  }

  if (!$("task-pinned-wrapper")) {
    const pinWrapper = document.createElement("label");
    pinWrapper.id = "task-pinned-wrapper";
    pinWrapper.className =
      "flex items-center gap-2 p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-900 cursor-pointer";
    pinWrapper.innerHTML = `
      <input type="checkbox" id="task-pinned" class="w-4 h-4 rounded text-amber-600 cursor-pointer" />
      <span class="font-medium">📌 設為重要置頂（永遠固定於列表最上方）</span>
    `;
    const linkWrapper = $("task-link-wrapper");
    if (linkWrapper) {
      linkWrapper.insertAdjacentElement("afterend", pinWrapper);
    } else if (anchorEl) {
      anchorEl.insertAdjacentElement("afterend", pinWrapper);
    } else {
      $("task-form").appendChild(pinWrapper);
    }
  }
}

function openTaskModal(task = null) {
  const allowed = getAllowedCategories();
  if (allowed.length === 0) return;

  ensureExamTypeOption();
  ensureExtraFormFields();

  editingTaskId = task ? task.id : null;
  $("task-modal-title").textContent = task ? "編輯項目" : "發佈新作業／考試／公告";

  const allowedTeachers = allowed.filter((t) => TEACHER_TAGS.includes(t));
  const allowedSubjects = allowed.filter((t) => SUBJECT_TAGS.includes(t));
  const allowedOfficers = allowed.filter((t) => OFFICER_TAGS.includes(t));

  let optionsHtml = "";
  if (allowedTeachers.length > 0) {
    optionsHtml += `<optgroup label="導師專區">${
      allowedTeachers.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("")
    }</optgroup>`;
  }
  if (allowedSubjects.length > 0) {
    optionsHtml += `<optgroup label="各科小老師">${
      allowedSubjects.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("")
    }</optgroup>`;
  }
  if (allowedOfficers.length > 0) {
    optionsHtml += `<optgroup label="班級幹部">${
      allowedOfficers.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("")
    }</optgroup>`;
  }
  $("task-category").innerHTML = optionsHtml;

  const defaultCat = task
    ? task.category
    : (currentUser.role === "teacher" && allowedTeachers.length > 0
        ? allowedTeachers[0]
        : (allowedSubjects[0] || allowedOfficers[0] || allowedTeachers[0]));

  $("task-category").value = defaultCat;
  $("task-type").value = task
    ? task.type
    : ((OFFICER_TAGS.includes(defaultCat) || TEACHER_TAGS.includes(defaultCat)) ? "notice" : "homework");
  $("task-title").value = task ? task.title : "";
  $("task-due").value = task ? (task.dueDate || "") : "";
  $("task-desc").value = task ? (task.description || "") : "";
  $("task-link").value = task ? (task.link || "") : "";

  const allowPin = canPinTasks();
  $("task-pinned-wrapper").classList.toggle("hidden", !allowPin);
  $("task-pinned").checked = Boolean(task && task.pinned);

  $("task-modal").classList.remove("hidden");
}

$("task-category").addEventListener("change", () => {
  if (editingTaskId) return;
  const cat = $("task-category").value;
  $("task-type").value = (OFFICER_TAGS.includes(cat) || TEACHER_TAGS.includes(cat)) ? "notice" : "homework";
});

$("fab-add-task").addEventListener("click", () => openTaskModal(null));
$("btn-close-task-modal").addEventListener("click", () => $("task-modal").classList.add("hidden"));

$("task-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const category = $("task-category").value;
  if (!canEditCategory(category)) {
    alert("你沒有此分類的發佈權限！");
    return;
  }

  const rawLink = $("task-link") ? $("task-link").value.trim() : "";
  const safeLink = normalizeSafeUrl(rawLink);
  if (rawLink && !safeLink) {
    alert("相關連結格式不正確，請輸入完整網址（例如 https://...）");
    return;
  }

  const authorTitles = (currentUser.titles && currentUser.titles.length > 0)
    ? currentUser.titles.join("・")
    : (currentUser.role === "teacher" ? "導師" : "");

  const existingTask = editingTaskId ? allTasks.find((t) => t.id === editingTaskId) : null;
  const pinnedValue = canPinTasks()
    ? Boolean($("task-pinned") && $("task-pinned").checked)
    : Boolean(existingTask && existingTask.pinned);

  const payload = {
    type: $("task-type").value,
    category,
    title: $("task-title").value.trim(),
    dueDate: $("task-due").value || "",
    description: $("task-desc").value.trim(),
    link: safeLink,
    pinned: pinnedValue,
    authorId: currentUser.id,
    authorName: currentUser.name,
    authorTitles,
    updatedAt: serverTimestamp()
  };

  if (editingTaskId) {
    await updateDoc(doc(db, "tasks", editingTaskId), payload);
  } else {
    payload.createdAt = serverTimestamp();
    await addDoc(collection(db, "tasks"), payload);
  }

  $("task-modal").classList.add("hidden");
  clearAllRangeCache();

  currentTimeRange = getRangeForDate(payload.dueDate, payload.pinned);
  renderTimeRangeTabs();
  await loadTasksForRange(currentTimeRange, true);
});

// ==========================================
// 6. 管理員後台（名單匯入、權限設定、解綁）
// ==========================================
$("tab-tasks").addEventListener("click", () => switchTab("tasks"));
$("tab-admin").addEventListener("click", () => switchTab("admin"));

function switchTab(tab) {
  const isAdmin = currentUser && currentUser.role === "admin";
  const isTasks = !isAdmin || tab === "tasks";

  $("tasks-section").classList.toggle("hidden", !isTasks);
  $("admin-section").classList.toggle("hidden", isTasks || !isAdmin);

  $("tab-tasks").className = isTasks
    ? "px-3 py-1.5 text-xs font-semibold rounded-md bg-white shadow-sm text-slate-800"
    : "px-3 py-1.5 text-xs font-semibold rounded-md text-slate-500";

  if (isAdmin) {
    $("tab-admin").className = !isTasks
      ? "px-3 py-1.5 text-xs font-semibold rounded-md bg-white shadow-sm text-slate-800"
      : "px-3 py-1.5 text-xs font-semibold rounded-md text-slate-500";
  } else {
    $("tab-admin").classList.add("hidden");
  }

  if (!isTasks && isAdmin) loadUsers();
}

async function loadUsers() {
  if (!currentUser || currentUser.role !== "admin") return;
  const snap = await getDocs(collection(db, "users"));
  allUsers = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  renderUsers();
}

function renderUsers() {
  $("users-list").innerHTML = allUsers.map((u) => {
    const bound = Boolean(u.lineUserId);
    const statusBadge = bound
      ? `<span class="text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 font-medium">已綁定</span>`
      : `<span class="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-600">未綁定・代碼：<strong class="select-all text-slate-800">${escapeHtml(u.bindCode)}</strong></span>`;

    const roleMap = {
      admin: "管理員",
      teacher: "導師",
      editor: "幹部/小老師",
      student: "一般同學"
    };
    const tagsInfo = (u.role === "admin" || u.role === "teacher")
      ? "全部權限（含導師專區）"
      : (u.allowedTags && u.allowedTags.length > 0 ? u.allowedTags.join("、") : "無發佈權限");

    return `
      <div class="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <div class="flex items-center gap-2">
            <span class="font-bold text-sm">${escapeHtml(u.id)} ${escapeHtml(u.name)}</span>
            ${statusBadge}
          </div>
          <p class="text-xs text-slate-500 mt-1">
            角色：${roleMap[u.role] || "一般同學"}
            ${u.titles && u.titles.length ? `（${escapeHtml(u.titles.join("、"))}）` : ""}
            ｜可發佈：${escapeHtml(tagsInfo)}
          </p>
        </div>
        <div class="flex items-center gap-2 text-xs">
          <button data-uaction="edit-perm" data-uid="${escapeHtml(u.id)}"
            class="px-2.5 py-1.5 bg-blue-50 text-blue-700 rounded-lg font-medium">設定權限</button>
          ${bound ? `
            <button data-uaction="unbind" data-uid="${escapeHtml(u.id)}"
              class="px-2.5 py-1.5 bg-amber-50 text-amber-700 rounded-lg font-medium">解除綁定</button>
          ` : ""}
          ${u.id !== currentUser.id ? `
            <button data-uaction="delete-user" data-uid="${escapeHtml(u.id)}"
              class="px-2.5 py-1.5 bg-red-50 text-red-600 rounded-lg font-medium">刪除</button>
          ` : ""}
        </div>
      </div>
    `;
  }).join("");
}

$("btn-refresh-users").addEventListener("click", loadUsers);

$("btn-batch-import").addEventListener("click", async () => {
  if (!currentUser || currentUser.role !== "admin") return;
  const raw = $("batch-input").value.trim();
  if (!raw) return;

  const lines = raw.split(/\r?\n/);
  let added = 0;
  let updated = 0;

  for (const line of lines) {
    const parts = line.split(/[,\t\s]+/).map((s) => s.trim()).filter(Boolean);
    if (parts.length < 2) continue;

    const seatId = /^\d+$/.test(parts[0]) ? parts[0].padStart(2, "0") : parts[0].toUpperCase();
    let studentNumber = "";
    let name = "";

    if (parts.length >= 3) {
      studentNumber = parts[1].toUpperCase();
      name = parts[2];
    } else {
      name = parts[1];
    }

    const ref = doc(db, "users", seatId);
    const snap = await getDoc(ref);

    if (snap.exists()) {
      if (studentNumber) {
        const existing = snap.data();
        const patch = { studentNumber };
        if (!existing.lineUserId) {
          patch.bindCode = studentNumber;
          updated++;
        }
        await updateDoc(ref, patch);
      }
      continue;
    }

    await setDoc(ref, {
      name,
      studentNumber,
      bindCode: studentNumber || generateBindCode(),
      lineUserId: "",
      role: "student",
      titles: [],
      allowedTags: []
    });
    added++;
  }

  $("batch-input").value = "";
  alert(`處理完成！新增 ${added} 位，更新 ${updated} 位未綁定代碼。`);
  await loadUsers();
});

$("users-list").addEventListener("click", async (e) => {
  if (!currentUser || currentUser.role !== "admin") return;
  const btn = e.target.closest("button[data-uaction]");
  if (!btn) return;
  const { uaction, uid } = btn.dataset;
  const user = allUsers.find((u) => u.id === uid);
  if (!user) return;

  if (uaction === "edit-perm") {
    openPermModal(user);
  } else if (uaction === "unbind") {
    const nextCode = user.studentNumber || generateBindCode();
    if (!confirm(`確定要解除「${user.id} ${user.name}」的 LINE 綁定嗎？（解除後綁定碼將重設為 ${nextCode}）`)) return;
    await updateDoc(doc(db, "users", uid), {
      lineUserId: "",
      lineDisplayName: "",
      bindCode: nextCode
    });
    await loadUsers();
  } else if (uaction === "delete-user") {
    if (!confirm(`確定要刪除「${user.id} ${user.name}」的帳號資料嗎？`)) return;
    await deleteDoc(doc(db, "users", uid));
    await loadUsers();
  }
});

function ensureTeacherRoleOption() {
  const select = $("perm-role");
  if (!select.querySelector('option[value="teacher"]')) {
    const opt = document.createElement("option");
    opt.value = "teacher";
    opt.textContent = "導師（導師專區＋全站發佈，無後台）";
    const adminOpt = select.querySelector('option[value="admin"]');
    select.insertBefore(opt, adminOpt);
  }
}

function togglePermTagsVisibility() {
  const role = $("perm-role").value;
  $("perm-tags-wrapper").classList.toggle("hidden", role !== "editor");
}

$("perm-role").addEventListener("change", togglePermTagsVisibility);

function openPermModal(user) {
  if (!currentUser || currentUser.role !== "admin") return;
  ensureTeacherRoleOption();

  editingUserId = user.id;
  $("perm-modal-title").textContent = `設定權限：${user.id} ${user.name}`;
  $("perm-role").value = user.role || "student";
  $("perm-titles").value = (user.titles || []).join(", ");

  const userTags = user.allowedTags || [];
  const renderCheckbox = (tag) => `
    <label class="flex items-center gap-2 p-2 border border-slate-200 rounded-lg text-sm cursor-pointer hover:bg-slate-50">
      <input type="checkbox" name="perm-tag" value="${escapeHtml(tag)}" ${userTags.includes(tag) ? "checked" : ""}
        class="rounded text-emerald-600" />
      <span>${escapeHtml(tag)}</span>
    </label>
  `;

  $("perm-tags-checkboxes").innerHTML = `
    <div class="col-span-2 text-xs font-bold text-purple-700 bg-purple-50 px-2.5 py-1 rounded">
      導師專區（${TEACHER_TAGS.length} 項）
    </div>
    ${TEACHER_TAGS.map(renderCheckbox).join("")}
    <div class="col-span-2 text-xs font-bold text-sky-700 bg-sky-50 px-2.5 py-1 rounded mt-2">
      班級幹部（${OFFICER_TAGS.length} 項）
    </div>
    ${OFFICER_TAGS.map(renderCheckbox).join("")}
    <div class="col-span-2 text-xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded mt-2">
      各科小老師（${SUBJECT_TAGS.length} 項）
    </div>
    ${SUBJECT_TAGS.map(renderCheckbox).join("")}
  `;

  togglePermTagsVisibility();
  $("perm-modal").classList.remove("hidden");
}

$("btn-close-perm-modal").addEventListener("click", () => $("perm-modal").classList.add("hidden"));

$("perm-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentUser || currentUser.role !== "admin") return;

  const role = $("perm-role").value;
  let titles = $("perm-titles").value
    .split(/[,，、]/)
    .map((s) => s.trim())
    .filter(Boolean);

  const checkedTags = Array.from(document.querySelectorAll('input[name="perm-tag"]:checked'))
    .map((cb) => cb.value);

  if (role === "teacher" && titles.length === 0) {
    titles = ["導師"];
  } else if (role === "editor" && titles.length === 0 && checkedTags.length > 0) {
    titles = checkedTags.map((tag) =>
      SUBJECT_TAGS.includes(tag) ? `${tag}小老師` : tag
    );
  }

  const allowedTags = (role === "admin" || role === "teacher")
    ? ["ALL"]
    : (role === "editor" ? checkedTags : []);

  await updateDoc(doc(db, "users", editingUserId), {
    role,
    titles: role === "student" ? [] : titles,
    allowedTags
  });

  $("perm-modal").classList.add("hidden");
  await loadUsers();
});

init();
