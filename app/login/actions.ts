"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  GATE_COOKIE,
  GATE_COOKIE_MAX_AGE,
  gatePassword,
  issueGateToken,
  timingSafeEqual,
} from "@/lib/gate";
import { createServerClient } from "@/lib/supabase";

export type LoginState = { message: string } | null;

/**
 * 열린 리다이렉트를 막는다. 우리 앱 안의 경로만 허용한다.
 *
 * "/" 로 시작하고 "//" 가 아니라는 검사만으로는 부족하다. "/\evil.com" 은 브라우저가
 * 역슬래시를 슬래시로 바꿔 "//evil.com" 으로 읽는다. 그래서 실제로 URL 로 해석해 보고
 * 출처가 바뀌지 않는 경우만 통과시킨다.
 */
function safeNext(from: string): string {
  if (!from.startsWith("/") || from.startsWith("//")) return "/";
  if (from.includes("\\") || /[\u0000-\u001f\u007f]/.test(from)) return "/";
  try {
    const base = "http://internal.invalid";
    const u = new URL(from, base);
    if (u.origin !== base) return "/";
    return `${u.pathname}${u.search}`;
  } catch {
    return "/";
  }
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * 시도 제한의 단위. IP 원문은 DB 에 넣지 않고 해시만 넣는다.
 * Vercel 은 x-forwarded-for 의 첫 값을 실제 접속 IP 로 채운다.
 */
async function clientKey(): Promise<string> {
  const h = await headers();
  const ip =
    h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || "unknown";
  return sha256Hex(`band-room-login:${ip}`);
}

/**
 * 시도 제한 RPC 호출. 008 마이그레이션 전이거나 DB 가 잠시 안 될 때는 제한 없이 넘어간다.
 * 제한 장치가 고장 났다고 부원이 로그인을 못 하면 안 된다.
 */
async function rpcQuiet<T>(fn: string, key: string): Promise<T | null> {
  try {
    const { data, error } = await createServerClient().rpc(fn, { p_key: key });
    if (error) {
      console.error(`[login] ${fn}`, error);
      return null;
    }
    return data as T;
  } catch (e) {
    console.error(`[login] ${fn}`, e);
    return null;
  }
}

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const password = gatePassword();
  const from = safeNext(String(formData.get("from") ?? "/"));

  // 게이트가 꺼져 있으면 로그인 화면에 머물 이유가 없다.
  if (!password) redirect(from);

  const key = await clientKey();
  const blockedFor = (await rpcQuiet<number>("login_blocked_for", key)) ?? 0;
  if (blockedFor > 0) {
    return {
      message: `시도가 너무 많습니다. ${Math.ceil(blockedFor / 60)}분 후에 다시 시도해주세요.`,
    };
  }

  // 길이가 달라도 비교 시간이 같도록 해시끼리 비교한다.
  const input = String(formData.get("password") ?? "");
  if (!timingSafeEqual(await sha256Hex(input), await sha256Hex(password))) {
    await rpcQuiet("login_record_failure", key);
    return { message: "비밀번호가 맞지 않습니다." };
  }

  await rpcQuiet("login_clear_failures", key);

  const store = await cookies();
  store.set(GATE_COOKIE, await issueGateToken(password), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: GATE_COOKIE_MAX_AGE,
    path: "/",
  });

  redirect(from);
}
