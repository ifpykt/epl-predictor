const root = document.querySelector("#app");
const labels = { in_progress: "В работе", control: "На контроле", done: "Выполнено" };
const priorities = { normal: "Обычный", high: "Высокий", critical: "Критический" };
let data;
const zone = "Europe/Moscow";
const dateKey = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
const weekday = new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC", weekday: "long" });
const dateLabel = new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC", day: "numeric", month: "long" });
const wallTime = new Intl.DateTimeFormat("ru-RU", { timeZone: zone, hour: "2-digit", minute: "2-digit" });
let showDone = false;
let currentDay;

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
async function api(url, options = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Ошибка");
  return body;
}

function fmt(value, dateOnly = false) {
  if (!value) return "";
  return new Date(value).toLocaleString("ru-RU", dateOnly ? { day: "2-digit", month: "short", year: "numeric" } : { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function taskCard(task) {
  const overdue = task.due_date && task.status !== "done" && new Date(task.due_date) < new Date();
  const color = /^#[0-9a-f]{6}$/i.test(task.color) ? ` style="--task-color:${task.color}"` : "";
  return `<article class="task priority-${task.priority}"${color}>
    <div class="task-heading"><h3>${esc(task.title)}</h3><button class="icon edit-task" data-id="${task.id}" aria-label="Изменить напоминание">•••</button></div>
    ${task.description ? `<p>${esc(task.description)}</p>` : ""}
    <footer><span>${labels[task.status]}</span>${task.priority !== "normal" ? `<span>${priorities[task.priority]}</span>` : ""}
    ${task.due_date ? `<time class="${overdue ? "overdue" : ""}">${overdue ? "Просрочено · " : "До "}${fmt(task.due_date, true)}</time>` : ""}</footer>
  </article>`;
}

function renderTasks() {
  const list = document.querySelector("#task-list");
  const tasks = data.tasks.filter((task) => (task.status === "done") === showDone);
  list.innerHTML = tasks.map(taskCard).join("") || `<p class="empty">${showDone ? "Выполненных напоминаний нет" : "Активных напоминаний нет"}</p>`;
}

function updateClock() {
  const clock = document.querySelector("#clock");
  if (!clock) return;
  const now = new Date();
  clock.textContent = wallTime.format(now);
  const day = dateKey.format(now);
  if (day !== currentDay) {
    currentDay = day;
    const date = new Date(day);
    document.querySelector("#clock-date").textContent = `${weekday.format(date)}, ${dateLabel.format(date)}`;
    renderCalendar();
  }
}

function render() {
  root.innerHTML = `<header class="top">
    <div class="clock"><time id="clock"></time><div><span id="clock-date"></span><small>Московское время</small></div></div>
    <nav><a href="/">Прогнозы</a><button class="ghost" id="history">История</button><button class="ghost" id="fullscreen" hidden>Во весь экран</button><button class="ghost" id="logout">Выйти</button></nav>
  </header>
  <main class="workspace">
    <section class="panel agenda" aria-labelledby="calendar-title">
      <header class="panel-header"><h1 id="calendar-title">Совещания</h1><button class="secondary" id="calendar-refresh" type="button" hidden>Обновить</button></header>
      <div class="panel-body" id="calendar-events" aria-live="polite"></div>
    </section>
    <aside class="panel reminders" aria-labelledby="task-title">
      <header class="panel-header"><h2 id="task-title">Напоминания</h2><button class="primary" id="add-task" type="button">Добавить</button></header>
      <div class="panel-body" id="task-list"></div>
      <footer class="task-switch"><button class="ghost" id="task-filter" type="button">Показать выполненные</button></footer>
    </aside>
  </main>`;
  bind();
  currentDay = undefined;
  updateClock();
  renderTasks();
}

let calendar;
let calendarLoading = false;
let calendarError = false;

function renderCalendar() {
  const events = document.querySelector("#calendar-events");
  if (!events) return;
  const refresh = document.querySelector("#calendar-refresh");
  refresh.hidden = calendar?.status === "unconfigured";
  refresh.disabled = calendarLoading;
  refresh.onclick = () => loadCalendar(true);

  const now = new Date();
  const today = dateKey.format(now);
  const tomorrow = new Date(today);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const nextDay = tomorrow.toISOString().slice(0, 10);
  const days = new Map();
  for (const event of calendar?.events ?? []) {
    const day = event.allDayDate || dateKey.format(new Date(event.start));
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(event);
  }
  const items = [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, meetings]) => {
    const date = new Date(day);
    const marker = day === today ? "Сегодня" : day === nextDay ? "Завтра" : "";
    const rows = meetings.map((event) => `<article class="meeting">
      <time datetime="${esc(event.start)}">${calendarTime(event)}</time><h3>${esc(event.title)}</h3>
    </article>`).join("");
    return `<section class="meeting-day">
      <h2>${weekday.format(date)}, ${dateLabel.format(date)}${marker ? ` <span class="day-marker${day === today ? " today" : ""}">${marker}</span>` : ""}</h2>
      ${rows}
    </section>`;
  }).join("");
  let message = "";
  if (calendarLoading && !calendar) message = "Загружаем совещания…";
  else if (calendarError || calendar?.status === "unavailable") message = "Яндекс Календарь временно недоступен";
  else if (calendar?.status === "stale") message = "Обновление не удалось. Показаны последние полученные совещания.";
  else if (calendar?.status === "unconfigured") message = "Яндекс Календарь пока не подключён";
  else if (!items) message = "На ближайшие 7 дней совещаний нет";
  if (message && calendar?.diagnostic) message += ` · ${calendar.diagnostic}`;
  events.innerHTML = (message ? `<div class="empty">${esc(message)}</div>` : "") + items;
}

function calendarTime(event) {
  if (event.allDayDate) return "В течение дня";
  const start = new Date(event.start);
  const end = new Date(event.end);
  if (end <= start) return wallTime.format(start);
  const endDay = dateKey.format(end);
  const endDate = dateKey.format(start) === endDay ? "" : `${dateLabel.format(new Date(endDay))}, `;
  return `${wallTime.format(start)}–${endDate}${wallTime.format(end)}`;
}

async function loadCalendar(refresh = false) {
  if (calendarLoading) return;
  calendarLoading = true;
  calendarError = false;
  renderCalendar();
  try {
    calendar = await api(`/api/dela/calendar${refresh ? "?refresh=1" : ""}`);
  } catch {
    calendarError = true;
  } finally {
    calendarLoading = false;
    renderCalendar();
  }
}

function dialog(title, content, submitText = "Сохранить") {
  const box = document.createElement("dialog");
  box.innerHTML = `<form method="dialog"><header><h2>${title}</h2><button value="cancel" formnovalidate class="icon" aria-label="Закрыть">×</button></header>${content}<footer><button value="cancel" formnovalidate class="secondary">Отмена</button><button value="default" class="primary submit">${submitText}</button></footer></form>`;
  document.body.append(box); box.showModal(); box.addEventListener("close", () => box.remove()); return box;
}

function taskDialog(task = {}) {
  const color = task.color || "#69e1bd";
  const box = dialog(task.id ? "Изменить напоминание" : "Новое напоминание", `<label>Название<input name="title" value="${esc(task.title)}" required maxlength="180"></label><label>Описание<textarea name="description" rows="4">${esc(task.description)}</textarea></label><div class="form-grid"><label>Статус<select name="status">${Object.entries(labels).map(([v,l]) => `<option value="${v}" ${task.status === v ? "selected" : ""}>${l}</option>`).join("")}</select></label><label>Приоритет<select name="priority">${Object.entries(priorities).map(([v,l]) => `<option value="${v}" ${task.priority === v ? "selected" : ""}>${l}</option>`).join("")}</select></label></div><label>Срок<input name="dueDate" type="datetime-local" value="${task.due_date ? new Date(new Date(task.due_date).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0,16) : ""}"></label><div class="color-options"><label>Цвет метки<input name="color" type="color" value="${esc(color)}"></label><label><input name="defaultColor" type="checkbox" ${task.color ? "" : "checked"}>По приоритету</label></div>${task.id ? `<button type="button" class="delete" id="delete-task">Удалить напоминание</button>` : ""}`);
  const form = box.querySelector("form");
  form.elements.color.oninput = () => { form.elements.defaultColor.checked = false; };
  form.addEventListener("submit", async (event) => {
    if (event.submitter?.value === "cancel") return;
    event.preventDefault();
    const { defaultColor, ...body } = Object.fromEntries(new FormData(form));
    if (defaultColor) body.color = null;
    const submit = form.querySelector(".submit");
    submit.disabled = true;
    try {
      await api(task.id ? `/api/dela/tasks/${task.id}` : "/api/dela/tasks", { method: task.id ? "PATCH" : "POST", body: JSON.stringify(body) });
      box.close();
      await load();
    } catch (error) {
      alert(error.message);
    } finally {
      submit.disabled = false;
    }
  });
  box.querySelector("#delete-task")?.addEventListener("click", async () => {
    if (!confirm("Удалить напоминание?")) return;
    try {
      await api(`/api/dela/tasks/${task.id}`, { method: "DELETE" });
      box.close();
      await load();
    } catch (error) {
      alert(error.message);
    }
  });
}

function historyDialog() {
  dialog("История изменений", `<div class="history">${data.history.map((x) => `<article><time>${fmt(x.created_at)}</time><div><b>${esc(x.action)}</b><span>${esc(x.actor_name)}${x.details?.title ? ` · ${esc(x.details.title)}` : ""}</span></div></article>`).join("") || "История пока пуста"}</div>`);
}

function bind() {
  document.querySelector("#add-task").onclick = () => taskDialog();
  document.querySelector("#history").onclick = historyDialog;
  document.querySelector("#logout").onclick = async () => { await api("/api/logout", { method: "POST" }); location.href = "/"; };
  document.querySelector("#task-filter").onclick = (event) => {
    showDone = !showDone;
    event.currentTarget.textContent = showDone ? "Показать активные" : "Показать выполненные";
    renderTasks();
    document.querySelector("#task-list").scrollTop = 0;
  };
  document.querySelector("#task-list").onclick = (event) => {
    const button = event.target.closest(".edit-task");
    if (button) taskDialog(data.tasks.find((task) => String(task.id) === button.dataset.id));
  };
  const fullscreen = document.querySelector("#fullscreen");
  fullscreen.hidden = !document.fullscreenEnabled;
  fullscreen.onclick = async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  };
}

document.addEventListener("fullscreenchange", () => {
  const button = document.querySelector("#fullscreen");
  if (button) button.textContent = document.fullscreenElement ? "Свернуть экран" : "Во весь экран";
});

async function load() {
  try {
    data = await api("/api/dela/state");
    if (document.querySelector("#task-list")) renderTasks();
    else render();
  } catch (error) {
    if (!data) root.innerHTML = `<main class="denied"><h1>Дела</h1><p>${esc(error.message)}</p><a href="/">Вернуться на сайт прогнозов</a></main>`;
  }
}
load();
loadCalendar();
setInterval(updateClock, 1000);
setInterval(() => {
  if (!document.hidden) load();
}, 60_000);
setInterval(() => {
  if (!document.hidden) loadCalendar();
}, 5 * 60_000);
