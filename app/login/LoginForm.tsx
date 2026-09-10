"use client";

import { useActionState, useState } from "react";
import { loginAction, type LoginState } from "@/app/login/actions";

export default function LoginForm({ from }: { from: string }) {
  const [result, formAction, pending] = useActionState<LoginState, FormData>(loginAction, null);
  // React 19 는 form action 이 끝나면 비제어 입력을 리셋한다.
  // 틀렸을 때 다시 처음부터 치게 하지 않으려고 제어 컴포넌트로 둔다.
  const [password, setPassword] = useState("");

  return (
    <form action={formAction} className="mt-5 space-y-3">
      <input type="hidden" name="from" value={from} />
      <input
        name="password"
        type="password"
        required
        autoFocus
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        className="w-full rounded-lg border border-neutral-300 px-3 py-2.5 outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:focus:border-white"
        placeholder="비밀번호"
      />

      {result ? (
        <p
          role="alert"
          className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"
        >
          {result.message}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={pending}
        className="min-h-11 w-full rounded-lg bg-neutral-900 font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
      >
        {pending ? "확인 중…" : "들어가기"}
      </button>
    </form>
  );
}
