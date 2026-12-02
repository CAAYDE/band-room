"use client";

import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { nowKST } from "@/lib/time";

/**
 * 다른 사람이 잡은 예약을 내 화면에 반영한다.
 *
 * 예전에는 브라우저가 Supabase Realtime 에 직접 붙었다. 그러려면 브라우저에 Supabase
 * 주소와 키가 있어야 했고, 개발자 도구만 열면 그 키로 DB 를 직접 부를 수 있었다.
 * 이제 브라우저는 Supabase 를 모른다. 대신 일정 간격으로 서버에서 시간표를 다시 받는다.
 *
 * 간격은 상황에 따라 바꾼다.
 *   평소              : 30초 — 공유 달력처럼 가끔 보는 화면이라 이 정도로 충분하다.
 *   예약 오픈 직후 15분 : 5초 — 여러 팀이 같은 칸을 노리는 시간대다.
 * 탭이 보이지 않을 때는 멈추고, 다시 보이면 바로 한 번 갱신한다.
 */
const NORMAL_MS = 30_000;
const HOT_MS = 5_000;
/** 이 간격 안에 들어온 갱신 요청은 한 번으로 합친다. */
const MIN_REFRESH_GAP_MS = 3_000;

/**
 * 예약 기간은 매달 15일 17:00, 말일 17:00 에 열린다 (lib/time.ts 의 bookingOpensAt).
 * 그 직전 5분부터 직후 15분까지를 경쟁 시간대로 본다.
 */
function isHotWindow(): boolean {
  const k = nowKST();
  const day = k.getDate();
  const lastDay = new Date(k.getFullYear(), k.getMonth() + 1, 0).getDate();
  if (day !== 15 && day !== lastDay) return false;
  const minutes = k.getHours() * 60 + k.getMinutes();
  return minutes >= 16 * 60 + 55 && minutes < 17 * 60 + 15;
}

export default function LiveRefresher() {
  const router = useRouter();
  const lastRef = useRef(0);

  const refresh = useCallback(() => {
    if (document.visibilityState !== "visible") return;
    if (Date.now() - lastRef.current < MIN_REFRESH_GAP_MS) return;
    lastRef.current = Date.now();
    router.refresh();
  }, [router]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = () => {
      timer = setTimeout(() => {
        refresh();
        schedule();
      }, isHotWindow() ? HOT_MS : NORMAL_MS);
    };
    schedule();

    document.addEventListener("visibilitychange", refresh);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refresh]);

  return null;
}
