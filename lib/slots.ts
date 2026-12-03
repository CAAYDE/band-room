/**
 * 하루 안의 시간 계산. 단위는 전부 "그날 00:00(KST)부터의 분"이다.
 *
 * 화면(시간표·예약 시트)이 쓰는 판단을 여기 모은다.
 *   - 어떤 구간이 비어 있는가
 *   - 이 시작 시각에서 어디까지 늘릴 수 있는가 (그리고 무엇에 막히는가)
 *   - 원하는 시간이 막혔을 때 가장 가까운 대안은 무엇인가
 *
 * 최종 판정은 DB(no_overlap 제약)가 한다. 여기는 "눌러보고서야 거절당하지 않게"
 * 미리 보여주는 용도다.
 *
 * 이 파일은 외부 의존이 없다. `node --test` 로 바로 검증한다 (lib/slots.test.ts).
 */

export const SLOT = 30;
/** 운영 시간 09:00 ~ 24:00 */
export const OPEN_MIN = 9 * 60;
export const CLOSE_MIN = 24 * 60;

/** 09:00, 09:30, …, 23:30 — 시작할 수 있는 모든 칸. */
export const SLOT_STARTS: number[] = Array.from(
  { length: (CLOSE_MIN - OPEN_MIN) / SLOT },
  (_, i) => OPEN_MIN + i * SLOT,
);

/** 예약 시트의 길이 칩. 실제 댓글 데이터에서 많이 쓰인 길이 위주. */
export const DURATION_CHIPS = [60, 90, 120, 150, 180, 240, 300];

export type Busy = { id: string; start: number; end: number; label: string };

/** [start, end) 가 busy 와 겹치는가. 반개구간이라 끝과 시작이 맞닿으면 겹치지 않는다. */
export function overlaps(b: Busy, start: number, end: number): boolean {
  return b.start < end && start < b.end;
}

/** 가장 먼저 부딪히는 예약. 없으면 null. */
export function firstConflict(busy: Busy[], start: number, end: number): Busy | null {
  let hit: Busy | null = null;
  for (const b of busy) {
    if (overlaps(b, start, end) && (!hit || b.start < hit.start)) hit = b;
  }
  return hit;
}

export function isFree(busy: Busy[], start: number, end: number): boolean {
  return firstConflict(busy, start, end) === null;
}

/**
 * start 에서 시작해 늘릴 수 있는 가장 늦은 종료 시각과, 그걸 막는 원인.
 *   blocker: 다음 예약 (없으면 null — 마감이나 최대 길이에 막힘)
 * start 자체가 막혀 있으면 end === start.
 */
export function maxFreeEnd(
  busy: Busy[],
  start: number,
  maxDuration: number,
): { end: number; blocker: Busy | null } {
  const cap = Math.min(CLOSE_MIN, start + maxDuration);
  if (!isFree(busy, start, start + SLOT)) {
    return { end: start, blocker: firstConflict(busy, start, start + SLOT) };
  }
  let blocker: Busy | null = null;
  for (const b of busy) {
    if (b.start >= start + SLOT && b.start < cap && (!blocker || b.start < blocker.start)) {
      blocker = b;
    }
  }
  return blocker ? { end: blocker.start, blocker } : { end: cap, blocker: null };
}

/**
 * 원하는 시간이 막혔을 때 같은 날 같은 길이로 잡을 수 있는 가장 가까운 시간.
 * 원래 시작 시각과의 거리순, 거리가 같으면 뒤쪽(늦은 시각)을 먼저.
 * 뒤쪽 우선인 이유: 댓글 데이터에서 양보는 거의 "늦게 시작"이었다 ("20시부터 두시간만").
 *
 * notBefore: 이보다 이른 시작은 제안하지 않는다 (지난 시각).
 */
export function suggestAlternatives(
  busy: Busy[],
  start: number,
  duration: number,
  opts: { notBefore?: number; limit?: number } = {},
): { start: number; end: number }[] {
  const notBefore = opts.notBefore ?? OPEN_MIN;
  const limit = opts.limit ?? 2;
  const candidates = SLOT_STARTS.filter(
    (s) => s !== start && s >= notBefore && s + duration <= CLOSE_MIN && isFree(busy, s, s + duration),
  );
  candidates.sort((a, b) => {
    const da = Math.abs(a - start);
    const db = Math.abs(b - start);
    return da !== db ? da - db : b - a;
  });
  return candidates.slice(0, limit).map((s) => ({ start: s, end: s + duration }));
}

/**
 * 이 시작 시각에서 고를 수 있는 길이 칩.
 * 기본 칩 중 하나도 안 들어가면 30분이라도 보여준다 (30분만 빈 틈).
 * current 가 칩에 없으면 (예: 기존 3시간 30분 예약 수정) 그것도 넣는다.
 */
export function durationChoices(
  busy: Busy[],
  start: number,
  maxDuration: number,
  current?: number,
): { minutes: number; ok: boolean }[] {
  const base = DURATION_CHIPS.filter((d) => d <= maxDuration);
  if (current && current <= maxDuration && !base.includes(current)) base.push(current);
  base.sort((a, b) => a - b);
  const { end } = maxFreeEnd(busy, start, maxDuration);
  const out = base.map((d) => ({ minutes: d, ok: start + d <= end }));
  if (!out.some((c) => c.ok) && end - start >= SLOT) {
    out.unshift({ minutes: SLOT, ok: true });
  }
  return out;
}

/** 원하는 길이가 안 되면 그 이하에서 가장 긴 것, 그것도 없으면 가능한 가장 짧은 것. */
export function pickDuration(
  choices: { minutes: number; ok: boolean }[],
  wanted: number,
): number | null {
  const ok = choices.filter((c) => c.ok).map((c) => c.minutes);
  if (ok.length === 0) return null;
  const notLonger = ok.filter((m) => m <= wanted);
  return notLonger.length ? Math.max(...notLonger) : Math.min(...ok);
}

/**
 * 시간표의 빈 칸 만들기. 누를 수 있는 칸(open, closed)은 30분마다 하나다 —
 * 19:30 시작이 흔해서, 칸을 누르는 것만으로 :30 에 시작할 수 있어야 한다.
 * (예전엔 1시간 칸을 누르면 :00 으로 열리고, :30 은 시트에서 다시 골라야 했다.)
 * 못 누르는 지난 칸(past)만 앞뒤가 같으면 1시간으로 합쳐 화면을 덜 어지럽게 한다.
 *
 * state(m) 은 그 30분 칸의 상태: "busy" 면 칸을 그리지 않는다.
 */
export type CellState = "busy" | "past" | "closed" | "open";
export function buildCells(
  state: (slotStart: number) => CellState,
): { start: number; span: 1 | 2; state: Exclude<CellState, "busy"> }[] {
  const out: { start: number; span: 1 | 2; state: Exclude<CellState, "busy"> }[] = [];
  for (let h = OPEN_MIN; h < CLOSE_MIN; h += 60) {
    const a = state(h);
    const b = state(h + SLOT);
    if (a === "past" && b === "past") {
      out.push({ start: h, span: 2, state: a });
      continue;
    }
    if (a !== "busy") out.push({ start: h, span: 1, state: a });
    if (b !== "busy") out.push({ start: h + SLOT, span: 1, state: b });
  }
  return out;
}

/** 분 → "HH:MM". 1440 은 "24:00". */
export function formatMin(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** 90 → "1시간 30분", 120 → "2시간", 30 → "30분" */
export function formatDuration(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h && m) return `${h}시간 ${m}분`;
  if (h) return `${h}시간`;
  return `${m}분`;
}

/** 칩용 짧은 표기: 90 → "1.5시간", 120 → "2시간", 30 → "30분" */
export function formatDurationShort(min: number): string {
  if (min < 60) return `${min}분`;
  const h = min / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)}시간`;
}
