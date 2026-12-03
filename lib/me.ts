"use client";

import { useSyncExternalStore } from "react";

/**
 * 이 브라우저의 사용자 정보. 로그인이 없으므로 localStorage 가 전부다.
 *
 *   booker : 예약자 이름 (내 이름). 처음 한 번 입력하면 기억한다.
 *   names  : 최근 예약에 쓴 팀 이름 (최대 5개, 최근 것이 앞).
 *
 * 여러 개를 기억하는 이유: 댓글 데이터에서 같은 사람이 "이태운"(개인연습)과
 * "이태운몬스터"(팀), "개판합주"와 "젠트팀"처럼 여러 이름으로 예약했다.
 *
 * "내 예약" 판정은 이 두 값으로 한다. 기기를 바꾸면 사라지지만, 표시용이라 괜찮다.
 * (권한이 아니다. 누구나 수정·취소할 수 있고, 취소에는 이름이 남는다)
 */

const BOOKER_KEY = "band-room:booker";
const NAMES_KEY = "band-room:recent-names";
/** 예전 버전이 팀 이름 하나만 기억하던 키. 처음 읽을 때 names 로 옮긴다. */
const LEGACY_TEAM_KEY = "band-room:team-name";
const EVENT = "band-room:me";
const MAX_NAMES = 5;

export type Me = { booker: string; names: string[] };

const EMPTY: Me = { booker: "", names: [] };

/** 개인연습은 팀 이름 "<이름> 개인연습" 으로 저장한다. (DB 변경 없이 시작 — worklog 참고) */
export const SOLO_SUFFIX = " 개인연습";
/** 팀 이름 20자 제한에서 접미사를 뺀 만큼. */
export const PERSON_NAME_MAX = 20 - SOLO_SUFFIX.length;

export function soloTeamName(person: string): string {
  return `${person.trim()}${SOLO_SUFFIX}`;
}
export function isSolo(teamName: string): boolean {
  return teamName.endsWith(SOLO_SUFFIX) && teamName.length > SOLO_SUFFIX.length;
}
export function soloOwner(teamName: string): string {
  return isSolo(teamName) ? teamName.slice(0, -SOLO_SUFFIX.length) : teamName;
}

// ---------------------------------------------------------------------------

function read(): Me {
  try {
    const booker = localStorage.getItem(BOOKER_KEY) ?? "";
    let names: string[] = [];
    const raw = localStorage.getItem(NAMES_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) names = parsed.filter((x): x is string => typeof x === "string");
    } else {
      const legacy = localStorage.getItem(LEGACY_TEAM_KEY);
      if (legacy) names = [legacy];
    }
    return { booker, names: names.slice(0, MAX_NAMES) };
  } catch {
    // 시크릿 모드·인앱 브라우저 제한 등. 기억 없이 동작한다.
    return EMPTY;
  }
}

// useSyncExternalStore 는 값이 같으면 같은 객체를 돌려줘야 한다 (매번 새 객체면 무한 렌더).
let cacheKey = "";
let cacheVal: Me = EMPTY;
function snapshot(): Me {
  const v = read();
  const key = JSON.stringify(v);
  if (key !== cacheKey) {
    cacheKey = key;
    cacheVal = v;
  }
  return cacheVal;
}

function subscribe(cb: () => void): () => void {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb); // 다른 탭
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

/** 서버 렌더와 첫 하이드레이션에서는 빈 값. 그 뒤 localStorage 값으로 바뀐다. */
export function useMe(): Me {
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY);
}

/** 예약에 성공한 뒤 부른다. */
export function rememberBooking(teamName: string, booker: string): void {
  try {
    const cur = read();
    const t = teamName.trim();
    const names = t ? [t, ...cur.names.filter((n) => n !== t)].slice(0, MAX_NAMES) : cur.names;
    localStorage.setItem(NAMES_KEY, JSON.stringify(names));
    if (booker.trim()) localStorage.setItem(BOOKER_KEY, booker.trim());
    window.dispatchEvent(new Event(EVENT));
  } catch {
    /* 무시 */
  }
}

export function rememberBooker(booker: string): void {
  try {
    if (!booker.trim()) return;
    localStorage.setItem(BOOKER_KEY, booker.trim());
    window.dispatchEvent(new Event(EVENT));
  } catch {
    /* 무시 */
  }
}

/** 이 예약이 "내 것"으로 보이는가. 표시용. */
export function isMine(me: Me, r: { team_name: string; booked_by?: string | null }): boolean {
  if (me.booker && r.booked_by && r.booked_by === me.booker) return true;
  if (me.booker && isSolo(r.team_name) && soloOwner(r.team_name) === me.booker) return true;
  return me.names.includes(r.team_name);
}
