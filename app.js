import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc,
  addDoc, updateDoc, deleteDoc, query, where, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// ==========================================
// 1. 系統設定區（LIFF_ID 已填入，請補上 firebaseConfig）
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

// 班級幹部（14 項）
const OFFICER_TAGS = [
  "班長", "副班長", "風紀", "總務",
  "學藝A", "學藝B", "升學A", "升學B",
  "實習", "輔導", "內衛生", "外衛生",
  "圖書", "康樂"
];

// 各科小老師（10 項）
const SUBJECT_TAGS = [
  "國文", "英文", "數學", "經濟", "會計",
  "數位科技", "金融", "商專", "程專", "商概"
];

const AVAILABLE_TAGS = [...OFFICER_TAGS, ...SUBJECT_TAGS];

// ==========================================
// 2. 初始化與全域狀態
// ==========================================
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

let lineProfile = null;
let currentUser = null;
let allTasks = [];
let allUsers = [];
let currentFilter = "ALL";
let editingTaskId = null;
let editingUserId = null;

const \$ = (id) => document.getElementById(id);

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function getTodayStr() {
  return new Date().toLocaleDateString("en-CA");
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
  if (currentUser.role === "admin" || (currentUser.allowedTags || []).includes("ALL")) {
    return AVAILABLE_TAGS;
  }
  return (currentUser.allowedTags || []).filter((t) => AVAILABLE_TAGS.includes(t));
}

function canEditCategory(category) {
  if (!currentUser) return false;
  if (currentUser.role === "admin") return true;
  return getAllowedCategories().includes(category);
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
    \$("loading-text").textContent = "正在比對班級帳號資料...";

    const q = query(collection(db, "users"), where("lineUserId", "==", lineProfile.userId));
    const snap = await getDocs(q);

    \$("loading-view").classList.add("hidden");

    if (snap.empty) {
      \$("bind-avatar").src = lineProfile.pictureUrl || "";
      \$("bind-line-name").textContent = lineProfile.displayName;
      \$("bind-view").classList.remove("hidden");
    } else {
      const userDoc = snap.docs[0];
      currentUser = { id: userDoc.id, ...userDoc.data() };
      enterApp();
    }
  } catch (err) {
    console.error("初始化失敗:", err);
    \$("loading-text").textContent = "載入失敗，請確認 firebaseConfig 是否已正確填入：" + err.message;
  }
}

\$("bind-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const studentId = \$("bind-student-id").value.trim();
  const inputCode = \$("bind-code").value.trim().toUpperCase();
  const errEl = \$("bind-error");
  errEl.classList.add("hidden");

  try {
    const userRef = doc(db, "users", studentId);
    const userSnap = await getDoc(userRef);

    if (!userSnap.exists()) {
      errEl.textContent = "查無此座號，請確認輸入是否正確（例如兩位數 01）。";
      errEl.classList.remove("hidden");
      return;
    }

    const data = userSnap.data();
    if (data.lineUserId) {
      errEl.textContent = "此座號已綁定其他 LINE 帳號，若有誤請聯繫管理員解綁。";
      errEl.classList.remove("hidden");
      return;
    }

    if ((data.bindCode || "").toUpperCase() !== inputCode) {
      errEl.textContent = "綁定碼錯誤，請向管理員確認。";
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

    \$("bind-view").classList.add("hidden");
    enterApp();
  } catch (err) {
    errEl.textContent = "綁定失敗：" + err.message;
    errEl.classList.remove("hidden");
  }
});

// ==========================================
// 4. 進入主系統與作業列表渲染
// ==========================================
async function enterApp() {
  \$("app-view").classList.remove("hidden");
  \$("user-avatar").src = lineProfile.pictureUrl || "";
  \$("user-name").textContent = currentUser.name;
  \$("user-seat").textContent = `${currentUser.id} 號`;

  const titlesText = (currentUser.titles && currentUser.titles.length > 0)
    ? currentUser.titles.join("・")
    : "一般同學";
  \$("user-titles").textContent = titlesText;

  if (currentUser.role === "admin") {
    \$("tab-admin").classList.remove("hidden");
  }
  if (getAllowedCategories().length > 0) {
    \$("fab-add-task").classList.remove("hidden");
  }

  renderCategoryFilters();
  await loadTasks();
}

function renderCategoryFilters() {
  const container = \$("category-filters");
  const filterItems = [
    { key: "ALL", label: "全部" },
    { key: "GROUP_SUBJECT", label: "全部科目" },
    { key: "GROUP_OFFICER", label: "全部班務" },
    ...SUBJECT_TAGS.map((t) => ({ key: t, label: t })),
    ...OFFICER_TAGS.map((t) => ({ key: t, label: t }))
  ];

  container.innerHTML = filterItems.map(({ key, label }) => {
    const active = currentFilter === key;
    return `
      <button data-filter="${escapeHtml(key)}"
        class="px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition ${
          active
            ? "bg-emerald-600 text-white shadow-sm"
            : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100"
        }">
        ${escapeHtml(label)}
      </button>
    `;
  }).join("");
}

\$("category-filters").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-filter]");
  if (!btn) return;
  currentFilter = btn.dataset.filter;
  renderCategoryFilters();
  renderTasks();
});

\$("toggle-hide-done").addEventListener("change", renderTasks);

async function loadTasks() {
  const snap = await getDocs(collection(db, "tasks"));
  allTasks = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  renderTasks();
}

function getDueBadge(dueDate, type) {
  if (!dueDate) {
    return type === "notice"
      ? `<span class="text-xs px-2 py-0.5 rounded bg-blue-50 text-blue-700 font-medium">常駐公告</span>`
      : `<span class="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-600">未定日期</span>`;
  }
  const safeDate = escapeHtml(dueDate);
  const today = getTodayStr();
  const diffMs = new Date(dueDate + "T00:00:00") - new Date(today + "T00:00:00");
  const diffDays = Math.round(diffMs / 86400000);

  if (diffDays < 0) {
    return `<span class="text-xs px-2 py-0.5 rounded bg-slate-200 text-slate-500">已截止 (${safeDate})</span>`;
  }
  if (diffDays === 0) {
    return `<span class="text-xs px-2 py-0.5 rounded bg-red-100 text-red-700 font-bold">今天截止！(${safeDate})</span>`;
  }
  if (diffDays <= 3) {
    return `<span class="text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">剩 ${diffDays} 天 (${safeDate})</span>`;
  }
  return `<span class="text-xs px-2 py-0.5 rounded bg-emerald-50 text-emerald-700">剩 ${diffDays} 天 (${safeDate})</span>`;
}

function renderTasks() {
  const today = getTodayStr();
  const completedIds = getCompletedIds();
  const hideDone = \$("toggle-hide-done").checked;

  let filtered = allTasks.filter((t) => {
    if (currentFilter === "GROUP_OFFICER" && !OFFICER_TAGS.includes(t.category)) return false;
    if (currentFilter === "GROUP_SUBJECT" && !SUBJECT_TAGS.includes(t.category)) return false;
    if (
      currentFilter !== "ALL" &&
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
    const aPast = a.dueDate && a.dueDate < today;
    const bPast = b.dueDate && b.dueDate < today;
    if (aPast !== bPast) return aPast ? 1 : -1;
    const aDate = a.dueDate || "9999-12-31";
    const bDate = b.dueDate || "9999-12-31";
    return aPast ? bDate.localeCompare(aDate) : aDate.localeCompare(bDate);
  });

  \$("task-count").textContent = `共 ${filtered.length} 筆項目`;

  if (filtered.length === 0) {
    \$("tasks-list").innerHTML = `
      <div class="text-center py-12 bg-white rounded-xl border border-slate-200 text-slate-400 text-sm">
        目前沒有符合條件的作業或公告
      </div>`;
    return;
  }

  \$("tasks-list").innerHTML = filtered.map((t) => {
    const isDone = completedIds.includes(t.id);
    const isPast = t.dueDate && t.dueDate < today;
    const editable = canEditCategory(t.category);