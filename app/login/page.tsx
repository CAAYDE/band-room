import LoginForm from "@/app/login/LoginForm";

export const metadata = { title: "합주실 예약" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string }>;
}) {
  const { from } = await searchParams;

  return (
    <main className="mx-auto flex min-h-[80dvh] max-w-sm flex-col justify-center px-4">
      <h1 className="text-xl font-bold">합주실 예약</h1>
      <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
        동아리 부원용입니다. 공용 비밀번호를 입력해주세요.
      </p>
      <LoginForm from={from ?? "/"} />
    </main>
  );
}
