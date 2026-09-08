"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { SUPABASE_ANON_KEY, SUPABASE_URL, getBrowserClient } from "@/lib/supabase";

/**
 * revalidatePath('/') 는 제출한 본인 화면만 갱신한다.
 * 16시 오픈 스파이크에는 남이 방금 잡은 슬롯을 모른 채 계속 탭하게 되므로,
 * reservations 변경을 구독해 화면을 다시 읽는다.
 *
 * 구독이 끊기거나 Realtime 이 꺼져 있는 경우를 대비해 60초 폴링을 폴백으로 둔다.
 */
export default function RealtimeRefresher() {
  const router = useRouter();

  useEffect(() => {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return;

    const supabase = getBrowserClient();
    const channel = supabase
      .channel("reservations-changes")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "reservations" },
        () => router.refresh(),
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [router]);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const id = setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [router]);

  return null;
}
