import {apiBaseFromConfig, parseKeywords, modeView, startConfirmation, createApiClient} from "./protocol.mjs";

const element = (id) => document.getElementById(id);
const sessionKey = "gallery-watch.control-session.v1";
let session = null, status = null, api = null, commandBusy = false, refreshBusy = false;
let lastCommand = null, serverOffset = 0, keywordDirty = false, connectionFailed = false;
function message(text, isError = false) {
  const box = element("message"); box.textContent = text; box.classList.toggle("error", isError); box.hidden = !text;
}
function storeSession(value) {
  session = value;
  try { value ? sessionStorage.setItem(sessionKey, JSON.stringify(value)) : sessionStorage.removeItem(sessionKey); } catch { /* Memory-only login still works. */ }
}
function lock(text = "") {
  storeSession(null); status = null; lastCommand = null; connectionFailed = false;
  element("dashboard").hidden = true; element("logout").hidden = true; element("login-panel").hidden = false;
  element("password").value = "";
  message(text, Boolean(text));
}
function enter(value) {
  storeSession(value); element("operator").textContent = value.operator;
  element("login-panel").hidden = true; element("dashboard").hidden = false; element("logout").hidden = false;
  element("demo-message").hidden = !window.GALLERY_CONTROL_CONFIG?.allowLocalDemo;
  message(""); render(); refreshStatus();
}
function displayError(error) {
  if (error.status === 401) { lock("접속 시간이 만료됐습니다. 비밀번호를 다시 입력해 주세요."); return; }
  message(error.name === "TimeoutError" ? "응답이 늦습니다. 상태를 확인한 뒤 다시 시도해 주세요." : error.message || "연결 상태를 확인해 주세요.", true);
}
function now() { return (Date.now() + serverOffset) / 1000; }
function formatTime(epoch) {
  return Number.isFinite(epoch) ? new Date(epoch * 1000).toLocaleTimeString("ko-KR", {timeZone: "Asia/Seoul", hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit"}) : "—";
}
const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString("ko-KR") : "0";
function render() {
  if (!session) return;
  const effective = connectionFailed ? {...status, online: false} : status;
  const online = effective?.online === true;
  element("connection-dot").classList.toggle("online", online);
  element("connection-label").textContent = !status ? "PC 상태 확인 중" : online ?
    effective.report?.worker_status === "running" ? "PC 연결됨" : "PC 연결됨 · 작업기 확인 필요" : "PC 연결 끊김";
  element("last-seen").textContent = status?.last_seen_epoch ? `마지막 연결 ${formatTime(status.last_seen_epoch)}` : "";
  element("offline-message").hidden = !status || online;
  for (const mode of ["posts", "comments"]) {
    const view = modeView(effective, mode, now()), detail = effective?.report?.modes?.[mode];
    const badge = element(`${mode}-badge`); badge.textContent = view.label;
    badge.classList.toggle("active", view.active); badge.classList.toggle("unknown", view.unknown);
    element(`${mode}-remaining`).textContent = view.remaining;
    for (const field of ["deleted", "blocked", "failed"]) element(`${mode}-${field}`).textContent = count(detail?.[field]);
    element(`${mode}-start`).disabled = commandBusy || !view.canStart;
    element(`${mode}-stop`).disabled = commandBusy || !session;
  }
  element("stop-all").disabled = commandBusy;
  element("refresh").disabled = refreshBusy;
  element("keywords-save").disabled = commandBusy || !online;
  const stored = status?.report?.keywords || [];
  element("keyword-count").textContent = `${stored.length}개`;
  element("keyword-cycle").textContent = stored.length ?
    `PC에 ${stored.length}개 저장됨 · 기본 순환 ${stored.length * 7}초, 처리량에 따라 더 걸릴 수 있습니다.` : "PC에 검색어를 저장한 후 댓글 모드를 시작해 주세요.";
  element("keyword-current").textContent = keywordDirty ? "입력한 변경사항은 아직 PC에 반영되지 않았습니다." : stored.length ? `현재 검색어: ${stored.join(" · ")}` : "";
  const error = status?.report?.last_error;
  element("worker-error").textContent = error ? `PC 작업기: ${error}` : ""; element("worker-error").hidden = !error;
  renderActivity();
}
function renderActivity() {
  const list = element("activity-list"), commands = status?.commands || [];
  list.replaceChildren();
  if (!commands.length) {
    const item = document.createElement("li"); item.className = "muted"; item.textContent = "아직 실행 요청이 없습니다."; list.append(item); return;
  }
  const names = {posts: "글 모드", comments: "댓글 모드", all: "전체 모드"};
  const actions = {start: "시작", stop: "중지", set_keywords: "검색어 저장"};
  for (const command of commands.slice(0, 10)) {
    const item = document.createElement("li"), description = document.createElement("div"), title = document.createElement("span"), detail = document.createElement("span"), badge = document.createElement("span");
    title.textContent = `${names[command.mode] || "모드"} ${actions[command.kind] || "요청"}`;
    detail.className = "activity-detail"; detail.textContent = `${formatTime(command.created_at_epoch)} · ${command.operator || "운영자"}${command.ack_detail ? ` · ${command.ack_detail}` : ""}`;
    const pending = command.status === "pending", expired = command.status === "expired";
    const applied = command.status === "acknowledged" && ["applied", "duplicate", "stopped"].includes(command.ack_status);
    badge.className = `activity-state${!pending && !applied ? " failed" : ""}`;
    badge.textContent = pending ? "PC 반영 대기" : expired ? "시간 만료" : applied ? "PC 반영 완료" : "실행 보류";
    description.append(title, detail); item.append(description, badge); list.append(item);
  }
}
async function refreshStatus() {
  if (!session || refreshBusy || !api) return;
  refreshBusy = true; render();
  try {
    const value = await api("/api/status");
    if (!session) return;
    status = value; connectionFailed = false;
    if (Number.isFinite(value.server_time_epoch)) serverOffset = value.server_time_epoch * 1000 - Date.now();
    if (!keywordDirty && document.activeElement !== element("keywords")) element("keywords").value = (value.report?.keywords || []).join("\n");
    if (lastCommand) {
      const outcome = value.commands?.find((command) => command.id === lastCommand.id);
      if (outcome && outcome.status !== "pending") {
        if (outcome.status === "acknowledged" && ["applied", "duplicate", "stopped"].includes(outcome.ack_status)) {
          message("PC에 명령이 반영됐습니다. 실제 실행 상태를 확인해 주세요.");
          if (lastCommand.kind === "set_keywords" && JSON.stringify(value.report?.keywords || []) === JSON.stringify(lastCommand.keywords)) {
            keywordDirty = false; element("keywords").value = (value.report?.keywords || []).join("\n");
          }
        } else message(outcome.status === "expired" ? "PC에 반영되기 전에 요청 시간이 만료됐습니다. 상태를 확인한 뒤 다시 요청해 주세요." :
          `PC에서 실행을 보류했습니다.${outcome.ack_detail ? ` ${outcome.ack_detail}` : ""}`, true);
        lastCommand = null;
      }
    }
  } catch (error) { connectionFailed = true; displayError(error); }
  finally { refreshBusy = false; render(); }
}
async function confirmStart(mode) {
  const dialog = element("confirm-dialog");
  element("confirm-title").textContent = `${mode === "posts" ? "글" : "댓글"} 긴급 모드를 시작할까요?`;
  element("confirm-description").textContent = startConfirmation(mode, status);
  dialog.returnValue = "cancel";
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), {once: true}); dialog.showModal();
  });
}
async function sendCommand(kind, mode, keywords) {
  if (commandBusy || !api || !session) return;
  if (kind === "start") {
    if (!modeView(connectionFailed ? {...status, online: false} : status, mode, now()).canStart) {
      message("PC 연결과 실행 상태를 먼저 확인해 주세요.", true); return;
    }
    try { if (!(await confirmStart(mode))) return; } catch (error) { displayError(error); return; }
  }
  commandBusy = true; render();
  try {
    const payload = {kind, mode}; if (keywords !== undefined) payload.keywords = keywords;
    const value = await api("/api/commands", payload); lastCommand = value.command;
    message("요청을 접수했습니다. PC에서 실제 반영됐는지 확인 중입니다.");
    await refreshStatus();
  } catch (error) { displayError(error); }
  finally { commandBusy = false; render(); }
}
element("login-form").addEventListener("submit", async (event) => {
  event.preventDefault(); if (!api) return;
  const password = element("password").value; element("password").value = ""; element("login-button").disabled = true;
  try {
    const value = await api("/api/login", {password}, {unauthenticated: true});
    enter({token: value.token, operator: value.operator, expires_at_epoch: value.expires_at_epoch});
  } catch (error) { displayError(error); }
  finally { element("login-button").disabled = !api; }
});
element("logout").addEventListener("click", () => lock());
element("refresh").addEventListener("click", refreshStatus);
element("confirm-cancel").addEventListener("click", () => element("confirm-dialog").close("cancel"));
element("confirm-accept").addEventListener("click", () => element("confirm-dialog").close("confirm"));
for (const mode of ["posts", "comments"]) {
  element(`${mode}-start`).addEventListener("click", () => sendCommand("start", mode));
  element(`${mode}-stop`).addEventListener("click", () => sendCommand("stop", mode));
}
element("stop-all").addEventListener("click", () => sendCommand("stop", "all"));
element("keywords").addEventListener("input", () => { keywordDirty = true; render(); });
element("keywords-save").addEventListener("click", () => {
  try { sendCommand("set_keywords", "comments", parseKeywords(element("keywords").value)); } catch (error) { displayError(error); }
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshStatus(); });
try {
  const base = apiBaseFromConfig(window.GALLERY_CONTROL_CONFIG);
  if (!base) {
    element("configuration-message").textContent = "관리 화면은 준비됐습니다. 제어 서버 주소를 연결하면 사용할 수 있습니다.";
    element("configuration-message").hidden = false; element("login-button").disabled = true;
  } else {
    api = createApiClient(base, {token: () => session?.token});
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem(sessionKey) || "null"); } catch { saved = null; }
    if (saved && typeof saved.token === "string" && saved.token.length <= 4096 && typeof saved.operator === "string" && saved.expires_at_epoch > Date.now() / 1000) enter(saved);
  }
} catch (error) { element("login-button").disabled = true; message(error.message, true); }
setInterval(() => { if (!document.hidden) refreshStatus(); }, 3000);
setInterval(render, 1000);
