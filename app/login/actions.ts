"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  GATE_COOKIE,
  GATE_COOKIE_MAX_AGE,
  gatePassword,
  gateToken,
  timingSafeEqual,
} from "@/lib/gate";

export type LoginState = { message: string } | null;

/** 열린 리다이렉트를 막는다. 우리 앱 안의 경로만 허용한다. */
function safeNext(from: string): string {
  return from.startsWith("/") && !from.startsWith("//") ? from : "/";
}

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const password = gatePassword();
  const from = safeNext(String(formData.get("from") ?? "/"));

  // 게이트가 꺼져 있으면 로그인 화면에 머물 이유가 없다.
  if (!password) redirect(from);

  const input = String(formData.get("password") ?? "");
  if (!timingSafeEqual(input, password)) {
    return { message: "비밀번호가 맞지 않습니다." };
  }

  const store = await cookies();
  store.set(GATE_COOKIE, await gateToken(password), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: GATE_COOKIE_MAX_AGE,
    path: "/",
  });

  redirect(from);
}
