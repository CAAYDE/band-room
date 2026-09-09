"use client";

import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { SUPABASE_ANON_KEY, SUPABASE_URL, getBrowserClient } from "@/lib/supabase";

/**
 * revalidatePath('/') 는 제출한 본인 화면만 갱신한다.
 * 16시 오픈 스파이크에는 남이 방금 잡은 슬롯을 모른 채 계속 탭하게 되므로,
 * reservations 변경을 구독해 화면을 다시 읽는다.
 *
 * 구독이 끊기거나 Realtime 이 꺼져 있는 경우를 대비해 60초 폴링을 폴백으로 둔다.
 */
/** 이 간격 안에 들어온 갱신 요청은 한 번으로 합친다. */
const MIN_REFRESH_GAP_MS = 5_000;

export default function RealtimeRefresher() {
  const router = useRouter();

  /**
   * 갱신을 한 곳으로 모은다.
   *
   * 예전에는 realtime 이벤트와 visibilitychange 가 각자 router.refresh() 를 불렀다.
   * 16시 오픈처럼 여러 팀이 연달아 예약하면 이벤트마다 RSC 를 새로 받았고,
   * 탭을 오갈 때마다 매번 서버 왕복이 한 번씩 더 붙었다.
   * 마지막 갱신 시각을 기억해 5초 안의 중복 요청을 접는다.
   */
  const lastRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(() => {
    if (document.visibilityState !== "visible") return;

    const wait = Math.max(0, MIN_REFRESH_GAP_MS - (Date.now() - lastRef.current));
    if (wait === 0) {
      lastRef.current = Date.now();
      router.refresh();
      return;
    }
    // 이미 예약된 갱신이 있으면 그것으로 충분하다.
    if (timerRef.current) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      lastRef.current = Date.now();
      router.refresh();
    }, wait);
  }, [router]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return;

    const supabase = getBrowserClient();
    const channel = supabase
      .channel("reservations-changes")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "reservations" },
        () => refresh(),
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [refresh]);

  useEffect(() => {
    const id = setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refresh]);

  return null;
}
