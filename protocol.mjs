export const FIXED_POLICY = Object.freeze({durationSeconds: 300, blockHours: 6, commentGapSeconds: 7});
export function apiBaseFromConfig(config) {
  if (!config || typeof config.apiBase !== "string" || !config.apiBase.trim()) return null;
  const candidate = config.apiBase.trim().replace(/\/$/, "");
  const url = new URL(candidate);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.origin !== candidate || url.username || url.password || url.search || url.hash ||
      (url.protocol !== "https:" && !(config.allowLocalDemo === true && local && url.protocol === "http:"))) {
    throw new Error("API 주소는 HTTPS 서버 주소여야 합니다.");
  }
  return candidate;
}
export function parseKeywords(input) {
  const values = input.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
  if (values.length > 30 || values.some((value) => value.length > 100 || /[\x00-\x1f\x7f]/.test(value))) {
    throw new Error("검색어는 한 줄에 하나씩, 최대 30개·각 100자까지 입력해 주세요.");
  }
  return [...new Set(values)];
}
export function remainingText(expiresAt, now) {
  if (!Number.isFinite(expiresAt) || !Number.isFinite(now)) return "—";
  const seconds = Math.max(0, Math.ceil(expiresAt - now));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
export function modeView(status, mode, now) {
  const state = status?.report?.modes?.[mode];
  if (!status?.online || !state) return {label: "확인 필요", active: false, unknown: true, remaining: "—", canStart: false};
  const ready = status.report.worker_status === "running";
  if (state.stopping) return {label: "중지 완료 확인 중", active: false, unknown: false, remaining: "—", canStart: false};
  if (!state.active) return {label: "꺼짐", active: false, unknown: false, remaining: "—",
    canStart: ready && (mode !== "comments" || status.report.keywords?.length > 0)};
  const expired = Number.isFinite(state.expires_at_epoch) && state.expires_at_epoch <= now;
  return {label: expired ? "종료 확인 중" : "실행 중", active: true, unknown: false,
    remaining: remainingText(state.expires_at_epoch, now), canStart: false};
}
export function startConfirmation(mode, status) {
  if (!["posts", "comments"].includes(mode)) throw new Error("실행 모드를 확인해 주세요.");
  const words = status?.report?.keywords || [];
  if (mode === "comments" && !words.length) throw new Error("PC에 검색어를 먼저 저장해 주세요.");
  return mode === "posts"
    ? "지금부터 작성되는 비회원·흰딱 게시글 전체를 삭제하고 6시간 차단합니다.\n반복 횟수나 AI 점수와 관계없이 처리하며 5분 후 자동 종료됩니다."
    : `지금부터 작성되는 아래 검색어 일치 댓글 중 비회원·흰딱 댓글을 삭제하고 6시간 차단합니다.\n5분 후 자동 종료됩니다.\n\nPC에 저장된 검색어\n${words.map((word) => `· ${word}`).join("\n")}`;
}
export const ERROR_MESSAGES = Object.freeze({
  invalid_password: "비밀번호가 맞지 않습니다.", login_rate_limited: "로그인 시도가 많습니다. 잠시 후 다시 시도해 주세요.",
  authentication_required: "접속 시간이 만료됐습니다. 비밀번호를 다시 입력해 주세요.",
  origin_not_allowed: "이 화면의 주소가 제어 서버에 등록되지 않았습니다.",
  configuration_required: "제어 서버 연결 설정이 필요합니다.", service_unavailable: "제어 서버에 연결할 수 없습니다.",
  device_offline: "PC가 연결되지 않아 시작할 수 없습니다.", device_not_ready: "PC 작업기가 준비되지 않았습니다.",
  keywords_required: "PC에 검색어를 먼저 저장해 주세요.", invalid_keywords: "검색어 길이와 개수를 확인해 주세요.",
  invalid_fields: "허용되지 않은 설정이 포함되어 있습니다.", invalid_command: "실행 명령을 확인해 주세요.",
  request_too_large: "요청 내용이 너무 큽니다.",
});
export function createApiClient(base, {fetchImpl = fetch, token = () => null} = {}) {
  if (!base) throw new Error("API 주소를 먼저 설정해 주세요.");
  return async function request(path, body, {unauthenticated = false} = {}) {
    if (!["/api/login", "/api/status", "/api/commands"].includes(path)) throw new Error("허용되지 않은 제어 요청입니다.");
    const headers = new Headers();
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (!unauthenticated) {
      const current = token(); if (!current) throw new Error("비밀번호를 입력해 주세요.");
      headers.set("Authorization", `Bearer ${current}`);
    }
    const response = await fetchImpl(`${base}${path}`, {method: body === undefined ? "GET" : "POST", headers,
      body: body === undefined ? undefined : JSON.stringify(body), credentials: "omit", cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(10_000)});
    let value;
    try { value = await response.json(); } catch { throw new Error("제어 서버 응답을 읽지 못했습니다."); }
    if (!response.ok) {
      const error = new Error(ERROR_MESSAGES[value.error] || "요청을 처리하지 못했습니다.");
      error.code = value.error; error.status = response.status; throw error;
    }
    return value;
  };
}
