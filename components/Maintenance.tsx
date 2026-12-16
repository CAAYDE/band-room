/**
 * 시간표를 불러오지 못할 때 시간표 대신 보여준다 (계획된 점검이든 갑작스러운 장애든 같은 문구).
 * DB 가 꺼졌을 때 뜨는 화면이므로 DB 에서 아무것도 읽지 않는다.
 * 복귀는 page.tsx 의 LiveRefresher 가 맡는다. 주소를 바꾸지 않으므로 보던 주도 그대로 돌아온다.
 */
export default function Maintenance() {
  return (
    <div
      role="status"
      className="flex min-h-[60dvh] flex-col items-center justify-center px-4 text-center"
    >
      <p className="text-lg font-semibold">지금은 점검 중이에요</p>
      <p className="mt-2 text-sm break-keep text-neutral-600 dark:text-neutral-400">
        잠시 후 자동으로 다시 열려요.
        <br />
        오래 계속되면 운영진에게 알려주세요.
      </p>
    </div>
  );
}
